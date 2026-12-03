# Coordinate system definitions for exports (src/data/crs-wkt.json): for each
# CRS in COMMON_CRS (src/data/formats.js), the ESRI WKT a Shapefile's .prj
# holds and the OGC WKT a GeoPackage's gpkg_spatial_ref_sys holds. The
# browser's GDAL can reproject but cannot hand back WKT, so it is made here,
# by GDAL itself: a one-point Shapefile and GeoPackage per CRS. Run from the
# repository root after changing COMMON_CRS:
#   Rscript scripts/make-crs.R
suppressMessages({
  library(sf)
  library(RSQLite)
  library(jsonlite)
})
src <- paste(readLines("src/data/formats.js"), collapse = "\n")
block <- regmatches(src, regexpr("COMMON_CRS = \\[[\\s\\S]*?\\]\\.map", src, perl = TRUE))
codes <- unique(regmatches(block, gregexpr("EPSG:[0-9]+", block))[[1]])
out <- list()
for (code in codes) {
  n <- as.integer(sub("EPSG:", "", code))
  pt <- st_sf(id = 1L, geometry = st_sfc(st_point(c(0, 0)), crs = n))
  dir <- tempfile()
  dir.create(dir)
  st_write(pt, file.path(dir, "p.shp"), quiet = TRUE)
  esri <- paste(readLines(file.path(dir, "p.prj"), warn = FALSE), collapse = "")
  st_write(pt, file.path(dir, "p.gpkg"), quiet = TRUE)
  db <- dbConnect(SQLite(), file.path(dir, "p.gpkg"))
  row <- dbGetQuery(db, sprintf("SELECT srs_name, organization, organization_coordsys_id, definition FROM gpkg_spatial_ref_sys WHERE organization_coordsys_id = %d", n))
  dbDisconnect(db)
  out[[code]] <- list(name = row$srs_name[1], esri = esri, ogc = row$definition[1])
}
writeLines(toJSON(out, auto_unbox = TRUE, pretty = FALSE), "src/data/crs-wkt.json")
cat(length(out), "coordinate systems,", file.size("src/data/crs-wkt.json"), "bytes\n")
