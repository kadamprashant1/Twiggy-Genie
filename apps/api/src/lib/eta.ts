// Delivery ETA model shared by the REST API and (from Day 2) the MCP tools.
// ETA = longest prep time in the order + travel time at an assumed city-traffic speed.
// AVG_SPEED_KMH = 20 is a documented assumption (see README "ETA calculation").
import { config } from "../env.js";

export interface LatLng {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_KM = 6371;

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = ((b.lat - a.lat) * Math.PI) / 180;
  const dLng = ((b.lng - a.lng) * Math.PI) / 180;
  const x =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((a.lat * Math.PI) / 180) * Math.cos((b.lat * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return EARTH_RADIUS_KM * 2 * Math.atan2(Math.sqrt(x), Math.sqrt(1 - x));
}

export function travelMinutes(km: number, avgSpeedKmh: number = config.avgSpeedKmh): number {
  return Math.round((km / avgSpeedKmh) * 60);
}

export function estimateEta(restaurant: LatLng, user: LatLng, prepTimeMin: number): number {
  const km = haversineKm(restaurant, user);
  return Math.round(prepTimeMin) + travelMinutes(km);
}
