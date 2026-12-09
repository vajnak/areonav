/**
 * Grid <-> planetary coordinates for a crop of an equirectangular map product.
 * In an equirectangular projection latitude and longitude are linear in
 * row and column, so bilinear interpolation of the corner values is exact.
 * Latitude is planetocentric, longitude east-positive (as in the PDS label).
 */
export function makeGeo(meta) {
  const { nw, ne, sw } = meta.georef.corners;
  const span = meta.n - 1;
  return {
    cellToLatLon(col, row) {
      return {
        lat: nw.lat + ((sw.lat - nw.lat) * row) / span,
        lon: nw.lon + ((ne.lon - nw.lon) * col) / span,
      };
    },
    latLonToCell(lat, lon) {
      return [
        ((lon - nw.lon) / (ne.lon - nw.lon)) * span,
        ((lat - nw.lat) / (sw.lat - nw.lat)) * span,
      ];
    },
  };
}

/** "18.46423° N, 77.49849° E" */
export function formatLatLon({ lat, lon }, digits = 5) {
  return `${Math.abs(lat).toFixed(digits)}° ${lat >= 0 ? 'N' : 'S'}, ` +
         `${Math.abs(lon).toFixed(digits)}° ${lon >= 0 ? 'E' : 'W'}`;
}
