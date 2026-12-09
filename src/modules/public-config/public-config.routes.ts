import { Router } from "express";
import config from "../../config/env";
import { sendSuccess } from "../utils/response.util";

// Runtime settings the web app needs before (or without) login. Everything returned here reaches browsers,
// so only values that are public by design belong in it.
const router = Router();

// The Google Maps JavaScript API runs in the browser and needs the key there. Serving it from the backend
// (whose settings come from SSM per environment) means changing it needs no frontend rebuild. The key must be
// restricted in Google Cloud to our domains. An empty key tells the web app that maps are turned off.
router.get("/maps-config", (_req, res) => {
  res.set("Cache-Control", "public, max-age=300");
  return sendSuccess(res, 200, { googleMapsApiKey: config.googleMaps.browserKey || null });
});

export default router;
