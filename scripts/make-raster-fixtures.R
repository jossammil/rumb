#!/usr/bin/env Rscript
# Small GeoTIFF fixtures for the raster e2e checks (tests/fixtures/rasters/),
# cut from USGS 3DEP 1/3 arc-second elevation (public domain), tile n33w091,
# read by range request so only the window is fetched:
#   dem-jackson.tif  elevation in metres, NAD83 longitude/latitude
#                    (EPSG:4269), about 60 m cells, Float32, a cloud-optimized
#                    GeoTIFF with overviews and nodata -9999 in one corner.
#   rgb-jackson.tif  the same ground coloured by height and shaded, 3 bands of
#                    bytes in UTM zone 15N (EPSG:26915), so drawing it needs a
#                    reprojection.
# Run from the repository root: Rscript scripts/make-raster-fixtures.R
# Needs terra (GDAL 3.8 or newer) and a network connection.
suppressMessages(library(terra))
out <- "tests/fixtures/rasters"
dir.create(out, showWarnings = FALSE, recursive = TRUE)
src <- rast("/vsicurl/https://prd-tnm.s3.amazonaws.com/StagedProducts/Elevation/13/TIFF/current/n33w091/USGS_13_n33w091.tif")

# Jackson and the Ross Barnett Reservoir's south end, about 19 by 17 km.
window <- ext(-90.30, -90.10, 32.25, 32.40)
dem <- aggregate(crop(src, window), fact = 6, fun = "mean")
names(dem) <- "elevation"
# A nodata corner, so the checks see transparent pixels.
dem[cells(dem, ext(-90.30, -90.28, 32.38, 32.40))] <- NA
writeRaster(dem, file.path(out, "dem-jackson.tif"), overwrite = TRUE, NAflag = -9999,
  datatype = "FLT4S", filetype = "COG",
  gdal = c("COMPRESS=DEFLATE", "PREDICTOR=3", "BLOCKSIZE=128", "OVERVIEWS=AUTO", "RESAMPLING=AVERAGE"))

# Colour by height (green low, tan high) under a hillshade, then project.
rng <- global(dem, range, na.rm = TRUE)
t <- (dem - rng[1, 1]) / (rng[1, 2] - rng[1, 1])
shade <- shade(terrain(dem, "slope", unit = "radians"), terrain(dem, "aspect", unit = "radians"), 45, 315)
shade <- shade / global(shade, max, na.rm = TRUE)[1, 1]
rgb <- c(
  (60 + 150 * t) * (0.55 + 0.45 * shade),
  (120 + 80 * t) * (0.55 + 0.45 * shade),
  (60 + 60 * t) * (0.55 + 0.45 * shade)
)
rgb <- project(rgb, "EPSG:26915", method = "bilinear", res = 60)
rgb <- round(clamp(rgb, 0, 255))
names(rgb) <- c("red", "green", "blue")
writeRaster(rgb, file.path(out, "rgb-jackson.tif"), overwrite = TRUE, datatype = "INT1U",
  NAflag = 0, gdal = c("COMPRESS=DEFLATE", "TILED=YES", "PHOTOMETRIC=RGB"))

for (f in list.files(out, full.names = TRUE)) {
  r <- rast(f)
  cat(basename(f), ":", nrow(r), "x", ncol(r), "x", nlyr(r), ",", crs(r, describe = TRUE)$code,
    ",", file.size(f), "bytes\n")
}
