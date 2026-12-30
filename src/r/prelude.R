# Prelude loaded into rumb's in-app webR session on startup.
# Exposes helpers to inspect loaded rumb map layers, read them as sf objects
# (or plain data.frames), push sf/data.frame results back onto the map, and
# send the latest R plot to the active rumb Story.

.rumb_dir <- "/tmp/rumb"
if (!dir.exists(.rumb_dir)) dir.create(.rumb_dir, recursive = TRUE)

.rumb_ensure_pkg <- function(pkg) {
  if (requireNamespace(pkg, quietly = TRUE)) return(invisible(TRUE))
  message("Installing R package '", pkg, "' from webR repository...")
  webr::install(pkg, quiet = FALSE)
  if (!requireNamespace(pkg, quietly = TRUE)) {
    stop("Package '", pkg, "' could not be installed. Check your network connection.", call. = FALSE)
  }
  invisible(TRUE)
}

rumb_layers <- function() {
  path <- file.path(.rumb_dir, "manifest.json")
  if (!file.exists(path)) {
    return(data.frame(
      id = character(0),
      name = character(0),
      features = integer(0),
      geometry = character(0),
      stringsAsFactors = FALSE
    ))
  }
  .rumb_ensure_pkg("jsonlite")
  m <- jsonlite::fromJSON(path)
  if (is.data.frame(m) && nrow(m) > 0) {
    keep <- intersect(c("id", "name", "features", "geometry"), names(m))
    return(m[, keep, drop = FALSE])
  }
  data.frame(
    id = character(0),
    name = character(0),
    features = integer(0),
    geometry = character(0),
    stringsAsFactors = FALSE
  )
}

rumb_layer <- function(name = NULL, as_sf = TRUE) {
  layers <- rumb_layers()
  if (nrow(layers) == 0) stop("No vector map layers are loaded in rumb.", call. = FALSE)
  idx <- if (is.null(name)) {
    1L
  } else {
    i <- which(layers$id == name | layers$name == name | tolower(layers$name) == tolower(name))
    if (length(i) == 0) {
      stop(
        "Layer '", name, "' not found. Available: ",
        paste(layers$id, collapse = ", "),
        call. = FALSE
      )
    }
    i[1L]
  }
  id <- layers$id[idx]
  geojson_path <- file.path(.rumb_dir, id, "layer.geojson")
  if (!file.exists(geojson_path)) {
    # rumb puts the layers here when it sees rumb_layer in the code it runs.
    file.create(file.path(.rumb_dir, "layers-asked"))
    stop("Layer '", id, "' was not ready. Run it again.", call. = FALSE)
  }
  if (isTRUE(as_sf)) {
    .rumb_ensure_pkg("sf")
    return(sf::st_read(geojson_path, quiet = TRUE))
  }
  .rumb_ensure_pkg("jsonlite")
  gj <- jsonlite::fromJSON(geojson_path, simplifyDataFrame = FALSE)
  props <- lapply(gj$features, function(f) {
    p <- f$properties
    if (is.null(p)) list() else p
  })
  cols <- unique(unlist(lapply(props, names)))
  if (length(cols) == 0) return(data.frame())
  df <- as.data.frame(
    lapply(cols, function(col) {
      vals <- lapply(props, function(p) if (is.null(p[[col]])) NA else p[[col]])
      unlist(lapply(vals, function(v) if (length(v) == 0) NA else v[[1L]]))
    }),
    stringsAsFactors = FALSE
  )
  names(df) <- cols
  df
}

rumb_add_layer <- function(x, name = "R result", key = NULL, target = NULL) {
  out_meta <- file.path(.rumb_dir, "out_meta.json")
  if (inherits(x, "sf")) {
    .rumb_ensure_pkg("sf")
    out_path <- file.path(.rumb_dir, "out_geo.geojson")
    if (file.exists(out_path)) unlink(out_path)
    # Transform to WGS84 (EPSG:4326) if a CRS is set.
    crs <- sf::st_crs(x)
    if (!is.na(crs) && crs != sf::st_crs(4326)) {
      x <- sf::st_transform(x, 4326)
    }
    sf::st_write(x, out_path, driver = "GeoJSON", quiet = TRUE, delete_dsn = TRUE)
    .rumb_ensure_pkg("jsonlite")
    jsonlite::write_json(
      list(kind = "geojson", name = as.character(name)[1L], file = out_path),
      out_meta,
      auto_unbox = TRUE
    )
    message("Queued sf layer '", name, "' (", nrow(x), " features) for rumb map.")
    return(invisible(x))
  }
  if (is.data.frame(x)) {
    .rumb_ensure_pkg("jsonlite")
    out_path <- file.path(.rumb_dir, "out_table.json")
    jsonlite::write_json(x, out_path, dataframe = "rows", na = "null", auto_unbox = TRUE)
    jsonlite::write_json(
      list(
        kind = "table",
        name = as.character(name)[1L],
        file = out_path,
        key = if (is.null(key)) NULL else as.character(key)[1L],
        target = if (is.null(target)) NULL else as.character(target)[1L]
      ),
      out_meta,
      auto_unbox = TRUE,
      null = "null"
    )
    message("Queued table '", name, "' (", nrow(x), " rows) to join onto rumb map.")
    return(invisible(x))
  }
  stop("rumb_add_layer() expects an sf object or a data.frame.", call. = FALSE)
}

rumb_add_plot <- function(title = "R plot") {
  out_plot <- file.path(.rumb_dir, "out_plot.json")
  .rumb_ensure_pkg("jsonlite")
  jsonlite::write_json(
    list(title = as.character(title)[1L]),
    out_plot,
    auto_unbox = TRUE
  )
  message("Queued latest R plot '", title, "' for active rumb Story.")
  invisible(TRUE)
}
