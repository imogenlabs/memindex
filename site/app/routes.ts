import { type RouteConfig, index, route } from "@react-router/dev/routes";
import pages from "../pages.json";

export default [
  ...pages.map((page) =>
    page.path === "/"
      ? index(page.file.replace(/^app\//, ""))
      : route(page.path.slice(1), page.file.replace(/^app\//, "")),
  ),
  route("docs/*", "routes/docs.tsx"),
  route("*", "routes/not-found.tsx"),
] satisfies RouteConfig;
