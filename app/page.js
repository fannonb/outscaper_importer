import { workspace } from "../lib/workspace.js";
import ListingApp from "./listing-app.js";

export const dynamic = "force-dynamic";

export default function Home() {
  const index = workspace();
  return <ListingApp initial={{
    saved: index.count(),
    runs: index.history(),
    imports: index.importedFiles(),
    configured: {
      outscraper: Boolean(process.env.OUTSCRAPER_API_KEY),
    },
  }} />;
}
