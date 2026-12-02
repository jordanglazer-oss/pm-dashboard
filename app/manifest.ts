import type { MetadataRoute } from "next";

/**
 * Web app manifest (served at /manifest.webmanifest): what lets the site be
 * added to a phone's home screen and open full screen like an app. Static;
 * reads and writes nothing. iOS only delivers push notifications to a site
 * installed this way (iOS 16.4 or later).
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "DFW Dashboard",
    short_name: "DFW Dashboard",
    description: "Portfolio management dashboard",
    id: "/",
    start_url: "/",
    scope: "/",
    display: "standalone",
    background_color: "#fbf7ee",
    theme_color: "#fbf7ee",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
