import "./globals.css";

export const metadata = {
  title: "Listing Export",
  description: "Find new Google Maps listings, check for duplicates, and export them to Excel.",
};

export default function RootLayout({ children }) {
  return <html lang="en"><body>{children}</body></html>;
}
