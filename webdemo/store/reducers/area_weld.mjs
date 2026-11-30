// Store reducer boundary intentionally re-exports the browser-safe pure
// transform.  Keeping this seam makes the durable command's authority explicit
// without coupling the geometry module to store internals.
export {
  AreaWeldError,
  applyAreaWeld,
  listAreaWeldFaces,
  listAreaWelds,
  previewAreaWeld,
} from "../../area_weld.mjs";
