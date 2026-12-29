import { createBrowserRouter, RouterProvider, type RouteObject } from "react-router-dom";
import { Layout } from "./components/Layout";
// Loaded with the app: together they are about 13 KB, and a lazily loaded page is held back 300 ms by React behind its placeholder.
import HomePage from "./pages/HomePage";
import SearchPage from "./pages/SearchPage";
import CardPage from "./pages/CardPage";
import NotFoundPage from "./pages/NotFoundPage";

export const routes: RouteObject[] = [
  {
    element: <Layout />,
    children: [
      { path: "/", element: <HomePage /> },
      { path: "/search", element: <SearchPage /> },
      { path: "/cards/:id", element: <CardPage /> },
      { path: "*", element: <NotFoundPage /> },
    ],
  },
];

export function App() {
  return <RouterProvider router={createBrowserRouter(routes)} />;
}
