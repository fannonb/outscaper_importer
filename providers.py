"""HTTP clients for the two documented listing endpoints."""

import json
from dataclasses import dataclass
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import HTTPRedirectHandler, Request, build_opener


OUTSCRAPER = "https://api.outscraper.cloud"
GOOGLE = "https://places.googleapis.com/v1/places:searchText"
BATCH_SIZE = 25


class ApiError(Exception):
    def __init__(self, message, status=None):
        super().__init__(message)
        self.status = status


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, url):
        return None


def json_request(provider, url, headers, payload=None):
    headers = {"Accept": "application/json", **headers}
    body = None
    if payload is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(payload).encode("utf-8")
    request = Request(url, data=body, headers=headers)
    try:
        with build_opener(NoRedirect).open(request, timeout=35) as response:
            if response.status == 204:
                return {"status": "Failure"}
            body = json.load(response)
    except HTTPError as error:
        reason = {
            400: "rejected the request parameters",
            401: "rejected the API key",
            402: "requires attention to account billing",
            403: "denied access. Check the key and enabled services",
            404: "could not find the requested result",
            422: "rejected the request parameters",
            429: "reported a usage limit",
        }.get(error.code, "returned an error")
        error.close()
        raise ApiError(f"{provider} {reason} (HTTP {error.code}).", error.code) from error
    except (URLError, TimeoutError, OSError) as error:
        raise ApiError(f"{provider} could not be reached. Check your connection.") from error
    except (ValueError, UnicodeError) as error:
        raise ApiError(f"{provider} returned an unreadable response.") from error
    if not isinstance(body, dict):
        raise ApiError(f"{provider} returned an unexpected response.")
    return body


def discover_ids(key, query):
    headers = {"X-Goog-Api-Key": key, "X-Goog-FieldMask": "places.id,nextPageToken"}
    payload = {"textQuery": query, "pageSize": 20}
    ids = []
    for _ in range(3):
        result = json_request("Google Places", GOOGLE, headers, payload)
        ids.extend(place["id"] for place in result.get("places", []) if place.get("id"))
        token = result.get("nextPageToken")
        if not token:
            break
        payload["pageToken"] = token
    return ids


@dataclass
class Discovery:
    matches: dict[str, list[str]]
    completed: int = 0
    capped: int = 0
    error: str = ""


def discover_batch(key, queries, progress):
    discovery = Discovery({})
    for position, query in enumerate(queries, start=1):
        progress(f"Searching Google Places ({position}/{len(queries)}) · {query}")
        try:
            ids = discover_ids(key, query)
        except ApiError as error:
            discovery.error = f"{query}: {error}"
            break
        discovery.completed += 1
        discovery.capped += len(ids) >= 60
        for place_id in dict.fromkeys(ids):
            discovery.matches.setdefault(place_id, []).append(query)
    return discovery


def submit_listings(key, ids):
    return json_request(
        "Outscraper", f"{OUTSCRAPER}/google-maps-search", {"X-API-KEY": key},
        {"query": ids, "limit": 1, "dropDuplicates": False, "async": True},
    )


def request_results(key, remote_id):
    return json_request(
        "Outscraper", f"{OUTSCRAPER}/requests/{quote(remote_id, safe='')}", {"X-API-KEY": key},
    )


def process_response(index, request_id, response):
    status = str(response.get("status", "")).lower()
    if status in {"success", "completed"} and isinstance(response.get("data"), list):
        index.complete_request(request_id, response["data"])
    elif status in {"failure", "failed", "error"}:
        index.update_request(request_id, "failed", "Outscraper reported that the request failed.")
    elif status not in {"pending", "running", "processing", "in progress"}:
        raise ApiError("Outscraper returned an unrecognized request status.")
    return status


def start_run(index, key, candidates):
    run_id = None
    submitted = 0
    for start in range(0, len(candidates), BATCH_SIZE):
        run_id, request_id, ready = index.begin_request(run_id, candidates[start:start + BATCH_SIZE])
        if not ready:
            continue
        accepted = False
        try:
            response = submit_listings(key, [item.query for item in ready])
            remote_id = response.get("id")
            if isinstance(remote_id, str) and remote_id:
                index.update_request(request_id, "pending", remote_id=remote_id)
                accepted = True
                submitted += len(ready)
            status = process_response(index, request_id, response)
            if status in {"pending", "running", "processing", "in progress"} and not accepted:
                raise ApiError("Outscraper accepted the request without returning its ID.")
            if not accepted and status in {"success", "completed"}:
                submitted += len(ready)
        except ApiError as error:
            if error.status in {400, 401, 402, 403, 404, 405, 413, 422, 429}:
                index.update_request(request_id, "failed", str(error))
                return run_id, submitted, str(error)
            message = f"{error} Check the run history before trying again."
            # Keep the reservation when the provider may already have received the batch.
            index.update_request(request_id, "pending" if accepted else "submitting", message)
            return run_id, submitted, message
    return run_id, submitted, ""


def collect_pending(index, key):
    for request in index.pending_requests():
        try:
            result = request_results(key, request["remote_id"])
            process_response(index, request["id"], result)
        except ApiError as error:
            if error.status in {404, 410}:
                index.update_request(
                    request["id"], "unavailable",
                    "The result was unavailable. Check the request in Outscraper before resubmitting.",
                )
                continue
            return str(error)
    return ""
