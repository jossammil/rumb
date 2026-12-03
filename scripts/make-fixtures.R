# Small import fixtures for the e2e checks (tests/fixtures/), cut from rumb's
# own public Mississippi layers: county boundaries (MARIS, 2015) and fire
# stations (HIFLD, 2020). Run from the repository root:
#   Rscript scripts/make-fixtures.R
# Needs sf (GDAL 3.8 or newer) and openxlsx.
suppressMessages({
  library(sf)
  library(openxlsx)
})
out <- "tests/fixtures"
dir.create(out, showWarnings = FALSE)
out <- normalizePath(out)
# Its own files only: web/ and rasters/ come from other scripts.
unlink(setdiff(list.files(out, full.names = TRUE), list.dirs(out, recursive = FALSE)))

counties <- st_read("public/data/ms/layers/county_boundaries_2015.geojson", quiet = TRUE)
counties <- counties[order(counties$name), ][1:12, c("name", "seat")]
counties$area_sqmi <- round(as.numeric(st_area(counties)) / 2589988.11, 1)
stations <- st_read("public/data/ms/layers/fire_stations_2020.geojson", quiet = TRUE)
stations <- stations[order(stations$name), ][1:25, c("name", "city", "zip")]

# GeoPackage with two layers, in Mississippi Transverse Mercator (EPSG:3814).
st_write(st_transform(counties, 3814), file.path(out, "ms.gpkg"), "counties", quiet = TRUE)
st_write(st_transform(stations, 3814), file.path(out, "ms.gpkg"), "stations", append = TRUE, quiet = TRUE)

# A zipped Shapefile in Mississippi East, US feet (EPSG:2254), with its .prj.
shp <- tempfile()
dir.create(shp)
st_write(st_transform(counties, 2254), file.path(shp, "counties.shp"), quiet = TRUE)
zip::zip(file.path(out, "counties_shp.zip"), list.files(shp), root = shp)
# The same Shapefile without its .prj, loose: the import asks for the CRS.
for (ext in c("shp", "shx", "dbf")) invisible(file.copy(file.path(shp, paste0("counties.", ext)), file.path(out, paste0("noprj.", ext))))

# A KMZ of fire stations.
kml <- tempfile(fileext = ".kml")
st_write(st_transform(stations, 4326), kml, driver = "KML", quiet = TRUE)
kmz <- tempfile()
dir.create(kmz)
file.copy(kml, file.path(kmz, "doc.kml"))
zip::zip(file.path(out, "stations.kmz"), "doc.kml", root = kmz)

# GPX: waypoints and one track through the first ten stations, written by
# hand (GDAL's GPX driver cannot add a second layer to a file).
pts <- st_transform(stations, 4326)
ll <- st_coordinates(pts)
esc <- function(x) gsub("<", "&lt;", gsub("&", "&amp;", x))
gpx <- c(
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<gpx version="1.1" creator="rumb fixtures" xmlns="http://www.topografix.com/GPX/1/1">',
  sprintf('<wpt lat="%.6f" lon="%.6f"><name>%s</name></wpt>', ll[, 2], ll[, 1], esc(pts$name)),
  "<trk><name>Station tour</name><trkseg>",
  sprintf('<trkpt lat="%.6f" lon="%.6f"/>', ll[1:10, 2], ll[1:10, 1]),
  "</trkseg></trk>",
  "</gpx>"
)
writeLines(gpx, file.path(out, "route.gpx"))

# A table with projected x and y (EPSG:3814): the import asks for the CRS.
xy <- st_coordinates(st_transform(stations, 3814))
write.csv(data.frame(name = stations$name, city = stations$city, x = round(xy[, 1], 1), y = round(xy[, 2], 1)), file.path(out, "stations_xy.csv"), row.names = FALSE)
# A workbook with longitude and latitude.
write.xlsx(data.frame(name = stations$name, zip = stations$zip, longitude = ll[, 1], latitude = ll[, 2]), file.path(out, "stations.xlsx"))

# FlatGeobuf, in longitude and latitude.
st_write(st_transform(counties, 4326), file.path(out, "counties.fgb"), quiet = TRUE)

cat("Fixtures:\n")
print(file.info(list.files(out, full.names = TRUE))[, "size", drop = FALSE])
