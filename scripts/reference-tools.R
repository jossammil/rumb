#!/usr/bin/env Rscript
# Independent toolbox results for the e2e checks (buffer-dissolve, spatial-join,
# field-calculator), computed by GEOS through sf on the same display files the
# toolbox reads. Distances and areas are in EPSG:3814 metres, the projection
# rumb's Mississippi tools use; dissolves union in longitude/latitude first, as
# the Dissolve tool does.
# Run at the repository root: Rscript scripts/reference-tools.R
suppressPackageStartupMessages(library(sf))
sf_use_s2(FALSE)
read <- function(path) {
  x <- st_read(path, quiet = TRUE)
  st_crs(x) <- 4269 # the display files are NAD83-based longitude/latitude
  x
}
mile <- 1609.344
sqmi <- function(x) as.numeric(st_area(x)) / mile^2
stations <- read("public/data/ms/layers/fire_stations_2020.geojson")
tracts <- read("public/data/ms/tracts.geojson")

# Buffer: 1 mile around each station (8 segments a quarter circle, as rumb's
# default), then the same buffers dissolved into one area.
buffers <- st_buffer(st_transform(stations, 3814), mile, nQuadSegs = 8)
dissolved <- st_union(buffers)

# Dissolve: the tracts merged by county; areas measured in EPSG:3814.
by_county <- aggregate(tracts["poverty_count"], by = list(county = tracts$county), FUN = length)
by_county <- st_transform(by_county, 3814)
county_area <- setNames(round(sqmi(by_county), 6), by_county$county)

# Spatial join: the stations each tract contains, counted.
contains <- lengths(st_contains(st_transform(tracts, 3814), st_transform(stations, 3814)))

out <- list(
  buffer = list(
    one = round(sqmi(buffers[1, ]), 6),
    total = round(sum(sqmi(buffers)), 4),
    dissolved = round(sqmi(dissolved), 4)
  ),
  dissolve = list(counties = length(county_area), area = as.list(county_area)),
  join = list(
    tracts = nrow(tracts),
    withStations = sum(contains > 0),
    stations = sum(contains),
    most = list(GEOID = tracts$GEOID[which.max(contains)], count = max(contains))
  )
)
jsonlite::write_json(out, "tests/tools-reference.json", auto_unbox = TRUE, digits = NA, pretty = TRUE)
message(sprintf(
  "buffer one %.4f sq mi, dissolved %.2f sq mi; %d counties, Hinds %.2f sq mi; %d of %d tracts hold %d stations",
  out$buffer$one, out$buffer$dissolved, out$dissolve$counties, county_area[["Hinds County"]],
  out$join$withStations, out$join$tracts, out$join$stations
))
