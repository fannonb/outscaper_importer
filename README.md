# Listing Export

A local Next.js workspace for searching Google Maps listings through Outscraper, checking the results against saved listings, and exporting new records to Excel.

## Open the app

On Windows, double-click **Start Listing Export.cmd**. Keep its console open while you work. The app opens at [127.0.0.1:3010](http://127.0.0.1:3010) and requires Node.js 22.18 or newer.

To run from the project directory:

```sh
npm ci --ignore-scripts
npm run dev
```

For a production build, run `npm run build` followed by `npm start`.

## Search and export

1. Use **Import Excel or CSV** to add earlier exports to the saved library.
2. Open **Add Outscraper API key**. The key is held until the page reloads or closes. You can also set the `OUTSCRAPER_API_KEY` environment variable before launching the app.
3. Select healthcare categories, a country, and a city. Kenya starts with Nairobi and Zimbabwe starts with Harare. Both city values are editable.
4. Set **Results per category** and choose **Find new listings**. The app checks returned listings against the local library and saves only new matches. Outscraper can still count returned duplicates toward usage.
5. Choose **Download Excel** when results are ready. Open **Downloads** to retrieve earlier exports or check a pending request.

Use **Saved listings** to browse business categories, locations, contact details, ratings, and status. Select a listing name to see its Google IDs. Imports recognize a `place_id`, `google_id`, or `cid` column and fill in missing business details when an existing ID matches. Store large CIDs as text in Excel to preserve their digits.

The Next.js app stores the library and downloadable results in `data/listings.sqlite3` across restarts. Outscraper documents that pending results are available from its API for four hours after completion. Review interrupted or unavailable requests in **Downloads** before retrying.
