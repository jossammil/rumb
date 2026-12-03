#!/usr/bin/env Rscript
# Independent raster results for the e2e checks (zonal-stats, sample-raster),
# computed by terra on the fixture DEM (tests/fixtures/rasters/dem-jackson.tif)
# and the display files the toolbox reads. terra's extract counts the cells
# whose centres fall inside a polygon, as rumb's zonal statistics do, and
# leaves out nodata; the standard deviation is the population one.
# Run at the repository root: Rscript scripts/reference-rasters.R
suppressPackageStartupMessages(library(terra))
dem <- rast("tests/fixtures/rasters/dem-jackson.tif")
read <- function(path) {
  x <- vect(path)
  crs(x) <- "EPSG:4269" # the display files are NAD83-based longitude/latitude
  x
}
tracts <- read("public/data/ms/tracts.geojson")
stations <- read("public/data/ms/layers/fire_stations_2020.geojson")

# Zonal statistics over the tracts that meet the DEM's extent.
tracts <- tracts[relate(tracts, as.polygons(ext(dem), crs = crs(dem)), "intersects")[, 1], ]
cells <- extract(dem, tracts)
names(cells) <- c("ID", "v")
zone <- function(v) {
  v <- v[!is.na(v)]
  n <- length(v)
  if (!n) return(list(count = 0))
  m <- mean(v)
  list(count = n, sum = sum(v), mean = m, min = min(v), max = max(v), std = sqrt(mean((v - m)^2)))
}
zones <- lapply(seq_len(nrow(tracts)), function(i) zone(cells$v[cells$ID == i]))
names(zones) <- tracts$GEOID

# Values at the fire stations on the DEM (nearest cell: the one each falls in).
inside <- stations[relate(stations, as.polygons(ext(dem), crs = crs(dem)), "intersects")[, 1], ]
values <- extract(dem, inside)[, 2]

out <- list(
  zonal = list(tracts = nrow(tracts), withCells = sum(sapply(zones, `[[`, "count") > 0), zones = zones),
  sample = list(stations = nrow(stations), inside = nrow(inside), withValues = sum(!is.na(values)), sum = sum(values, na.rm = TRUE))
)
jsonlite::write_json(out, "tests/rasters-reference.json", auto_unbox = TRUE, digits = NA, pretty = TRUE)
message(sprintf(
  "%d tracts meet the DEM, %d have cells; %d of %d stations on it, %d with values (sum %.3f m); terra %s",
  out$zonal$tracts, out$zonal$withCells, out$sample$inside, out$sample$stations, out$sample$withValues, out$sample$sum,
  packageVersion("terra")
))
