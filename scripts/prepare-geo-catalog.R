#!/usr/bin/env Rscript
# Separates a built region's boundary geometries from its indicator tables and
# writes the geo-catalog layout:
#   <out>/geo/<level>.geojson          boundary-only display GeoJSON
#   <out>/geo/<level>.parquet          boundary-only GeoParquet 1.1 (for DuckDB)
#   <out>/geo/<level>.neighbors.json   contiguity graphs (when available)
#   <out>/geo/catalog.json             long-form level/source/variable catalog
#   <out>/data/source=<src>/level=<level>/year=<yyyy>.parquet  Snappy wide tables
#
# Run at the repository root after prepare-data.R, prepare-layers.R and
# prepare-tables.R:
#   Rscript scripts/prepare-geo-catalog.R [--state MS] [--out DIR]
# R packages: jsonlite, arrow, sf, geojsonsf, rmapshaper.
source("scripts/lib/region.R")
suppressMessages({
  library(sf)
  library(arrow)
  library(jsonlite)
})
sf_use_s2(FALSE)

ctx <- region_context()
out <- ctx$out
national <- ctx$national
unit <- ctx$unit
ref_level <- if (national) "county" else "tract"

stage <- tempfile("rumb-geo-catalog-")
dir.create(file.path(stage, "geo"), recursive = TRUE)
dir.create(file.path(stage, "data"), recursive = TRUE)

read_j <- function(rel) read_json(file.path(out, rel), simplifyVector = FALSE)
write_j <- function(x, dest) {
  dir.create(dirname(dest), recursive = TRUE, showWarnings = FALSE)
  writeLines(toJSON(x, auto_unbox = TRUE, null = "null", digits = NA, pretty = TRUE), dest)
}

as_list_arr <- function(x) {
  if (length(x) == 0) return(list())
  unname(as.list(x))
}

# Writes a single boundary level: geo/<level>.geojson, geo/<level>.parquet, and
# optional geo/<level>.neighbors.json. Returns the level catalog entry.
write_level <- function(id, name, noun, nouns, category, vintage, credit,
                        display_sf, analytical_sf, id_field, label_field = "name",
                        group_field = NULL, neighbors_src = NULL, centers = NULL,
                        population_var = NULL, shoreline = FALSE) {
  keep_cols <- c(id_field, label_field, if (!is.null(group_field)) group_field)
  stopifnot(nrow(display_sf) == nrow(analytical_sf))
  stopifnot(identical(as.character(display_sf[[id_field]]), as.character(analytical_sf[[id_field]])))
  stopifnot(!anyDuplicated(display_sf[[id_field]]))

  # 1. Boundary-only GeoJSON with feature.id === properties[[id_field]].
  disp <- display_sf[, keep_cols, drop = FALSE]
  for (col in keep_cols) disp[[col]] <- as.character(disp[[col]])
  disp$feature_id <- disp[[id_field]]
  gj_rel <- file.path("geo", paste0(id, ".geojson"))
  gj_path <- file.path(stage, gj_rel)
  st_write(disp, gj_path, driver = "GeoJSON", quiet = TRUE, delete_dsn = TRUE,
           layer_options = c("ID_FIELD=feature_id", "ID_TYPE=String",
                             rfc7946(ctx), "COORDINATE_PRECISION=5"))

  # 2. Boundary-only GeoParquet 1.1 (WKB, ZSTD) for DuckDB spatial SQL.
  an <- analytical_sf[, keep_cols, drop = FALSE]
  for (col in keep_cols) an[[col]] <- as.character(an[[col]])
  an_geom <- st_geometry(an)
  wkb <- st_as_binary(an_geom, EWKB = FALSE)
  geom_col <- arrow::as_arrow_array(unclass(wkb), type = arrow::binary())
  attrs <- st_drop_geometry(an)
  args_list <- c(as.list(attrs), list(geometry = geom_col))
  tbl <- do.call(arrow::Table$create, args_list)
  gtypes <- unique(as.character(st_geometry_type(an_geom)))
  gtypes <- vapply(gtypes, function(gt) {
    switch(gt,
           POLYGON = "Polygon",
           MULTIPOLYGON = "MultiPolygon",
           LINESTRING = "LineString",
           MULTILINESTRING = "MultiLineString",
           POINT = "Point",
           MULTIPOINT = "MultiPoint",
           gt)
  }, character(1), USE.NAMES = FALSE)
  bb <- unname(as.numeric(st_bbox(an_geom)))
  geo_meta <- list(
    version = "1.1.0",
    primary_column = "geometry",
    columns = list(geometry = list(
      encoding = "WKB",
      geometry_types = I(gtypes),
      bbox = bb
    ))
  )
  tbl <- tbl$ReplaceSchemaMetadata(list(geo = toJSON(geo_meta, auto_unbox = TRUE, digits = 15)))
  pq_rel <- file.path("geo", paste0(id, ".parquet"))
  arrow::write_parquet(tbl, file.path(stage, pq_rel), compression = "zstd", chunk_size = 64)

  # 3. Contiguity neighbors, when available (symmetrize if an older shapefile graph is asymmetric).
  files <- list(display = gj_rel, parquet = pq_rel)
  if (!is.null(neighbors_src) && file.exists(file.path(out, neighbors_src))) {
    nb_rel <- file.path("geo", paste0(id, ".neighbors.json"))
    nb_raw <- read_json(file.path(out, neighbors_src), simplifyVector = FALSE)
    changed <- FALSE
    for (kind in names(nb_raw)) {
      g <- nb_raw[[kind]]
      if (!is.list(g)) next
      for (a in names(g)) {
        for (b in unlist(g[[a]])) {
          if (!is.null(g[[b]]) && !(a %in% unlist(g[[b]]))) {
            g[[b]] <- as.list(sort(unique(c(unlist(g[[b]]), a))))
            changed <- TRUE
          }
        }
      }
      nb_raw[[kind]] <- g
    }
    if (changed) {
      # Keep array formatting consistent (empty vectors stay [], 1-element stays ["x"]).
      for (kind in names(nb_raw)) {
        if (!is.list(nb_raw[[kind]])) next
        nb_raw[[kind]] <- lapply(nb_raw[[kind]], function(v) as.list(as.character(unlist(v))))
      }
      writeLines(toJSON(nb_raw, auto_unbox = TRUE), file.path(stage, nb_rel))
    } else {
      file.copy(file.path(out, neighbors_src), file.path(stage, nb_rel), overwrite = TRUE)
    }
    files$neighbors <- nb_rel
  }

  disp_bb <- round(unname(as.numeric(st_bbox(display_sf))), 4)
  entry <- list(
    id = id,
    name = name,
    noun = noun,
    nouns = nouns,
    category = category,
    count = as.integer(nrow(display_sf)),
    idField = id_field,
    labelField = label_field,
    vintage = vintage,
    credit = credit,
    bbox = disp_bb,
    files = files
  )
  if (!is.null(group_field)) entry$groupField <- group_field
  if (!is.null(centers) && file.exists(file.path(out, centers))) entry$centers <- centers
  if (!is.null(population_var)) entry$populationVar <- population_var
  if (isTRUE(shoreline)) entry$shoreline <- TRUE
  entry
}

# Writes a Hive-partitioned wide attribute table with Snappy compression
# (required so both browser hyparquet and DuckDB WASM can read it).
write_data_parquet <- function(source_id, level_id, year, df, id_field, target_ids) {
  stopifnot(id_field %in% names(df))
  df[[id_field]] <- as.character(df[[id_field]])
  idx <- match(target_ids, df[[id_field]])
  aligned <- df[idx, , drop = FALSE]
  aligned[[id_field]] <- as.character(target_ids)
  col_order <- c(id_field, sort(setdiff(names(aligned), id_field)))
  aligned <- aligned[, col_order, drop = FALSE]
  rownames(aligned) <- NULL

  rel <- sprintf("data/source=%s/level=%s/year=%d.parquet", source_id, level_id, as.integer(year))
  dest <- file.path(stage, rel)
  dir.create(dirname(dest), recursive = TRUE, showWarnings = FALSE)
  arrow::write_parquet(aligned, dest, compression = "snappy")
  rel
}

# Reads GeoParquet written by prepare-data.R into an sf object.
read_geoparquet <- function(path) {
  d <- as.data.frame(arrow::read_parquet(path))
  geom <- st_as_sfc(structure(lapply(d$geometry, as.raw), class = "WKB"), crs = "OGC:CRS84")
  d$geometry <- NULL
  st_sf(d, geometry = geom)
}

# ---- Load existing region metadata -------------------------------------------
library_path <- file.path(out, "layers", "library.json")
library_meta <- if (file.exists(library_path)) read_j("layers/library.json") else list(layers = list())
tables_path <- file.path(out, "tables", "index.json")
tables_meta <- if (file.exists(tables_path)) read_j("tables/index.json") else list(tables = list(), centers = list())
catalog_path <- file.path(out, "catalog.json")
region_catalog <- if (file.exists(catalog_path)) read_j("catalog.json") else NULL
template_catalog <- read_json("public/data/ms/catalog.json", simplifyVector = FALSE)
ref_meta <- if (!is.null(region_catalog)) region_catalog$layers[[1]] else template_catalog$layers[[1]]

levels <- list()
level_ids_map <- list()
sources <- list()
var_index <- list()   # keyed by var id -> variable entry
var_order <- character()
legacy_map <- list()

add_source <- function(id, name, shortName, credit, vintage = NULL, confidence = NULL,
                       modelBased = NULL, note = NULL, url = NULL, methodology = NULL) {
  if (!is.null(sources[[id]])) return(invisible())
  entry <- list(id = id, name = name, shortName = shortName, credit = credit)
  if (!is.null(vintage)) entry$vintage <- vintage
  if (!is.null(confidence)) entry$confidence <- confidence
  if (!is.null(modelBased)) entry$modelBased <- modelBased
  if (!is.null(note)) entry$note <- note
  if (!is.null(url)) entry$url <- url
  if (!is.null(methodology)) entry$methodology <- methodology
  sources[[id]] <<- entry
}

add_variable <- function(var_id, label, topic, source_id, avail_entry,
                         format = NULL, unit = NULL, moe = NULL, lcl = NULL, ucl = NULL,
                         ci = NULL, count = NULL, universe = NULL, countLabel = NULL,
                         universeLabel = NULL, flag = NULL, pool = NULL,
                         ageAdjusted = NULL, modelBased = NULL) {
  if (is.null(var_index[[var_id]])) {
    entry <- list(
      var = var_id,
      label = label,
      topic = topic,
      source = source_id,
      availability = list(avail_entry)
    )
    if (!is.null(format)) entry$format <- format
    if (!is.null(unit)) entry$unit <- unit
    if (!is.null(moe)) entry$moe <- moe
    if (!is.null(lcl)) entry$lcl <- lcl
    if (!is.null(ucl)) entry$ucl <- ucl
    if (!is.null(ci)) entry$ci <- ci
    if (!is.null(count)) entry$count <- count
    if (!is.null(universe)) entry$universe <- universe
    if (!is.null(countLabel)) entry$countLabel <- countLabel
    if (!is.null(universeLabel)) entry$universeLabel <- universeLabel
    if (!is.null(flag)) entry$flag <- flag
    if (!is.null(pool)) entry$pool <- pool
    if (!is.null(ageAdjusted)) entry$ageAdjusted <- ageAdjusted
    if (!is.null(modelBased)) entry$modelBased <- modelBased
    var_index[[var_id]] <<- entry
    var_order <<- c(var_order, var_id)
  } else {
    var_index[[var_id]]$availability[[length(var_index[[var_id]]$availability) + 1]] <<- avail_entry
  }
}

# ---- 1. State / national outline level ---------------------------------------
outline_path <- file.path(out, "outline.geojson")
if (file.exists(outline_path)) {
  outline_sf <- st_read(outline_path, quiet = TRUE)
  st_crs(outline_sf) <- "OGC:CRS84"
  outline_sf$GEOID <- rep(if (national) "US" else ctx$fips, nrow(outline_sf))
  outline_sf$name <- rep(ctx$name, nrow(outline_sf))
  if (nrow(outline_sf) > 1) {
    outline_sf <- st_sf(
      GEOID = if (national) "US" else ctx$fips,
      name = ctx$name,
      geometry = st_union(st_geometry(outline_sf))
    )
  }
  levels[[length(levels) + 1]] <- write_level(
    id = "state",
    name = if (national) "United States" else "State",
    noun = if (national) "country" else "state",
    nouns = if (national) "United States" else "state",
    category = "admin",
    vintage = "state2024",
    credit = "U.S. Census Bureau",
    display_sf = outline_sf,
    analytical_sf = outline_sf,
    id_field = "GEOID",
    label_field = "name"
  )
  level_ids_map[["state"]] <- as.character(outline_sf$GEOID)
}

# ---- 2. Reference layer (tracts for states, counties for national) -----------
ref_display_sf <- st_read(file.path(out, paste0(unit, ".geojson")), quiet = TRUE)
st_crs(ref_display_sf) <- "OGC:CRS84"
ref_analytical_sf <- read_geoparquet(file.path(out, paste0(unit, ".parquet")))

# Keep Mississippi's geo/tract.parquet compact (~1.5-2 MB) using the same 10 m
# shared-arc simplification that every other state uses in prepare-data.R.
if (!national && file.info(file.path(out, paste0(unit, ".parquet")))$size > 5 * 1024 * 1024) {
  keep_attrs <- st_drop_geometry(ref_analytical_sf[, c("GEOID", "name", "county"), drop = FALSE])
  text <- geojsonsf::sf_geojson(ref_analytical_sf["GEOID"], digits = 15)
  simp <- geojsonsf::geojson_sf(rmapshaper::apply_mapshaper_commands(text, "-simplify interval=10 keep-shapes"))
  stopifnot(identical(as.character(simp$GEOID), as.character(keep_attrs$GEOID)), all(!st_is_empty(simp)))
  ref_analytical_sf <- st_sf(keep_attrs, geometry = st_cast(st_geometry(simp), "MULTIPOLYGON"))
  st_crs(ref_analytical_sf) <- "OGC:CRS84"
}

ref_ids <- as.character(ref_display_sf$GEOID)
ref_nb <- read_j("neighbors.json")

# County level for state regions comes from chr_counties_2025 (single deduplicated copy).
layer_by_id <- setNames(library_meta$layers, vapply(library_meta$layers, `[[`, character(1), "id"))

if (!national && "chr_counties_2025" %in% names(layer_by_id)) {
  chr_meta <- layer_by_id[["chr_counties_2025"]]
  chr_sf <- st_read(file.path(out, chr_meta$file), quiet = TRUE)
  st_crs(chr_sf) <- "OGC:CRS84"
  county_disp <- st_sf(
    GEOID = as.character(chr_sf$id),
    name = as.character(chr_sf[[chr_meta$labelField]]),
    geometry = st_geometry(chr_sf)
  )
  levels[[length(levels) + 1]] <- write_level(
    id = "county",
    name = "Counties",
    noun = "county",
    nouns = "counties",
    category = "admin",
    vintage = "county2024",
    credit = "U.S. Census Bureau",
    display_sf = county_disp,
    analytical_sf = county_disp,
    id_field = "GEOID",
    label_field = "name",
    neighbors_src = chr_meta$neighbors,
    centers = "tables/counties-centers.json",
    population_var = "v051_rawvalue"
  )
  level_ids_map[["county"]] <- as.character(county_disp$GEOID)
}

if (national) {
  levels[[length(levels) + 1]] <- write_level(
    id = "county",
    name = "Counties",
    noun = "county",
    nouns = "counties",
    category = "admin",
    vintage = "county2024",
    credit = "U.S. Census Bureau",
    display_sf = ref_display_sf,
    analytical_sf = ref_analytical_sf,
    id_field = "GEOID",
    label_field = "name",
    group_field = "state",
    neighbors_src = "neighbors.json",
    centers = "tables/counties-centers.json",
    population_var = "acs_population",
    shoreline = !is.null(ref_nb$queenShore)
  )
  level_ids_map[["county"]] <- ref_ids
} else {
  levels[[length(levels) + 1]] <- write_level(
    id = "tract",
    name = "Census tracts",
    noun = "tract",
    nouns = "census tracts",
    category = "admin",
    vintage = "tract2020",
    credit = "U.S. Census Bureau",
    display_sf = ref_display_sf,
    analytical_sf = ref_analytical_sf,
    id_field = "GEOID",
    label_field = "name",
    group_field = "county",
    neighbors_src = "neighbors.json",
    centers = "tables/tracts-centers.json",
    population_var = "acs_population"
  )
  level_ids_map[["tract"]] <- ref_ids
}

# ---- 3. District polygon levels from layers/library.json ---------------------
COUNTY_LEGACY_IDS <- c(
  "chr_counties_2025",
  "census_county_housing_2020",
  "census_county_density_2020",
  "census_county_poverty_2020",
  "county_boundaries_2015"
)

DISTRICT_SPECS <- list(
  census_school_districts_2020 = list(
    id = "school_district", name = "School districts",
    noun = "school district", nouns = "school districts",
    idField = "GEOID", vintage = "school2020", populationVar = "census_population"
  ),
  public_school_districts_2016 = list(
    id = "public_school_district_2016", name = "Public school districts (2016)",
    noun = "school district", nouns = "public school districts",
    idField = "id", vintage = "district2016"
  ),
  chancery_court_districts_2005 = list(
    id = "chancery_court", name = "Chancery court districts",
    noun = "district", nouns = "chancery court districts",
    idField = "id", vintage = "district2005"
  ),
  community_college_districts_1995 = list(
    id = "community_college", name = "Community college districts",
    noun = "district", nouns = "community college districts",
    idField = "id", vintage = "district1995"
  ),
  highway_patrol_districts_2023 = list(
    id = "highway_patrol", name = "Highway Patrol districts",
    noun = "district", nouns = "Highway Patrol districts",
    idField = "id", vintage = "district2023"
  ),
  mental_health_regions_1998 = list(
    id = "mental_health", name = "Mental health regions",
    noun = "region", nouns = "mental health regions",
    idField = "id", vintage = "district1998"
  ),
  psap_areas_2009 = list(
    id = "psap", name = "911 service areas (PSAP)",
    noun = "area", nouns = "911 service areas",
    idField = "id", vintage = "district2009"
  ),
  psc_districts_2010 = list(
    id = "psc", name = "Public Service Commission districts",
    noun = "district", nouns = "PSC districts",
    idField = "id", vintage = "district2010"
  ),
  indian_lands_2020 = list(
    id = "indian_lands", name = "Tribal lands",
    noun = "area", nouns = "tribal lands",
    idField = "id", vintage = "tribal2020"
  )
)

for (layer in library_meta$layers) {
  if (!identical(layer$geometry, "polygon")) next
  if (layer$id %in% COUNTY_LEGACY_IDS) next
  spec <- DISTRICT_SPECS[[layer$id]]
  if (is.null(spec)) {
    lvl_id <- sub("_[0-9]{4}$", "", layer$id)
    spec <- list(
      id = lvl_id,
      name = layer$name,
      noun = "district",
      nouns = "districts",
      idField = "id",
      vintage = paste0("district", layer$vintage %||% "2024")
    )
  }
  dsf <- st_read(file.path(out, layer$file), quiet = TRUE)
  st_crs(dsf) <- "OGC:CRS84"
  raw_ids <- as.character(dsf$id)
  label_col <- layer$labelField %||% "name"
  raw_names <- if (label_col %in% names(dsf)) as.character(dsf[[label_col]]) else raw_ids
  clean_df <- data.frame(id_val = raw_ids, name = raw_names, stringsAsFactors = FALSE)
  names(clean_df)[1] <- spec$idField
  clean_sf <- st_sf(clean_df, geometry = st_geometry(dsf))

  levels[[length(levels) + 1]] <- write_level(
    id = spec$id,
    name = spec$name,
    noun = spec$noun,
    nouns = spec$nouns,
    category = "district",
    vintage = spec$vintage,
    credit = layer$credit %||% "State GIS",
    display_sf = clean_sf,
    analytical_sf = clean_sf,
    id_field = spec$idField,
    label_field = "name",
    neighbors_src = layer$neighbors,
    population_var = spec$populationVar
  )
  level_ids_map[[spec$id]] <- raw_ids
  if (!identical(layer$id, "census_school_districts_2020")) {
    legacy_map[[layer$id]] <- list(level = spec$id, vars = list())
  }
}

# ---- 4. Hive-partitioned Snappy data tables & variable catalog ---------------
ref_boundary <- if (national) "county2024" else "tract2020"

# 4a. ACS S1701 poverty (reference level, year 2024)
add_source(
  id = "acs_s1701",
  name = "ACS Poverty (S1701)",
  shortName = "ACS",
  credit = "ACS 2020–2024 · U.S. Census Bureau",
  vintage = "2020–2024",
  confidence = 90L,
  url = "https://data.census.gov/table/ACSST5Y2024.S1701"
)
s1701_cols <- intersect(
  c("GEOID", "poverty_pct", "poverty_moe", "poverty_count", "poverty_universe",
    "child_poverty_pct", "child_poverty_moe", "child_poverty_count", "child_poverty_universe"),
  names(ref_display_sf)
)
s1701_df <- st_drop_geometry(ref_display_sf[, s1701_cols, drop = FALSE])
s1701_file <- write_data_parquet("acs_s1701", ref_level, 2024L, s1701_df, "GEOID", ref_ids)
for (m in unlist(ref_meta$measures)) {
  fi <- ref_meta$fields[[m]]
  add_variable(
    var_id = m,
    label = fi$label,
    topic = "Social & economic",
    source_id = "acs_s1701",
    avail_entry = list(level = ref_level, year = 2024L, file = s1701_file, column = m, boundary = ref_boundary),
    format = "percent",
    unit = fi$unit %||% "%",
    moe = fi$moe,
    count = fi$count,
    universe = fi$universe,
    countLabel = fi$countLabel,
    universeLabel = fi$universeLabel
  )
}
legacy_map[[if (national) "counties" else "tracts"]] <- list(
  level = ref_level,
  defaultVar = "poverty_pct",
  vars = lapply(unlist(ref_meta$measures), function(m) list(var = m, year = 2024L))
)

# 4b. ACS Data Profiles (DP02-DP05, reference level, year 2024)
ACS_TOPICS <- list(
  acs_population = "Demographics",
  acs_under18_pct = "Demographics",
  acs_age65_pct = "Demographics",
  acs_black_nh_pct = "Demographics",
  acs_hispanic_pct = "Demographics",
  acs_uninsured_pct = "Clinical care",
  acs_disability_pct = "Disability",
  acs_no_hs_pct = "Social & economic",
  acs_bachelors_pct = "Social & economic",
  acs_unemployed_pct = "Social & economic",
  acs_median_income = "Social & economic",
  acs_snap_pct = "Social & economic",
  acs_no_vehicle_pct = "Physical environment",
  acs_broadband_pct = "Physical environment",
  acs_renter_pct = "Physical environment"
)

table_by_id <- setNames(tables_meta$tables, vapply(tables_meta$tables, `[[`, character(1), "id"))

if ("acs" %in% names(table_by_id)) {
  acs_t <- table_by_id[["acs"]]
  add_source(
    id = "acs_dp",
    name = "ACS Data Profiles (DP02–DP05)",
    shortName = "ACS",
    credit = acs_t$credit %||% "ACS 2020–2024 · U.S. Census Bureau",
    vintage = acs_t$vintage %||% "2020–2024",
    confidence = as.integer(acs_t$confidence %||% 90L)
  )
  acs_df <- as.data.frame(arrow::read_parquet(file.path(out, acs_t$parquet)))
  acs_file <- write_data_parquet("acs_dp", ref_level, 2024L, acs_df, "GEOID", ref_ids)
  for (m in unlist(acs_t$measures)) {
    fi <- acs_t$fields[[m]]
    add_variable(
      var_id = m,
      label = fi$label,
      topic = ACS_TOPICS[[m]] %||% "Demographics",
      source_id = "acs_dp",
      avail_entry = list(level = ref_level, year = 2024L, file = acs_file, column = m, boundary = ref_boundary),
      format = fi$format,
      unit = fi$unit,
      moe = fi$moe,
      count = fi$count,
      universe = fi$universe,
      countLabel = fi$countLabel,
      universeLabel = fi$universeLabel
    )
  }
}

# 4c. CDC PLACES (reference level, year 2025)
if ("places" %in% names(table_by_id)) {
  pl_t <- table_by_id[["places"]]
  add_source(
    id = "places",
    name = "CDC PLACES",
    shortName = "PLACES",
    credit = pl_t$credit %||% "CDC PLACES 2025",
    vintage = pl_t$vintage %||% "BRFSS 2023",
    confidence = as.integer(pl_t$confidence %||% 95L),
    modelBased = isTRUE(pl_t$modelBased),
    note = pl_t$note,
    url = pl_t$url,
    methodology = pl_t$methodology
  )
  pl_df <- as.data.frame(arrow::read_parquet(file.path(out, pl_t$parquet)))
  pl_file <- write_data_parquet("places", ref_level, 2025L, pl_df, "GEOID", ref_ids)
  for (m in unlist(pl_t$measures)) {
    fi <- pl_t$fields[[m]]
    add_variable(
      var_id = m,
      label = fi$label,
      topic = fi$group %||% "Health outcomes",
      source_id = "places",
      avail_entry = list(level = ref_level, year = 2025L, file = pl_file, column = m, boundary = ref_boundary),
      format = fi$format,
      unit = fi$unit,
      lcl = fi$lcl,
      ucl = fi$ucl,
      ci = fi$ci,
      pool = fi$pool,
      modelBased = isTRUE(fi$modelBased)
    )
  }
}

# 4d. County Health Rankings (county level, year 2025)
if ("chr_counties_2025" %in% names(layer_by_id) && "county" %in% names(level_ids_map)) {
  chr_meta <- layer_by_id[["chr_counties_2025"]]
  add_source(
    id = "chr",
    name = "County Health Rankings",
    shortName = "CHR",
    credit = chr_meta$credit %||% "County Health Rankings & Roadmaps 2025 · U.S. Census Bureau",
    vintage = as.character(chr_meta$vintage %||% "2025"),
    url = "https://www.countyhealthrankings.org/"
  )
  chr_sf <- st_read(file.path(out, chr_meta$file), quiet = TRUE)
  chr_df <- st_drop_geometry(chr_sf)
  chr_df$GEOID <- as.character(chr_df$id)
  keep_chr <- c("GEOID", setdiff(names(chr_df), c("id", "name", "GEOID")))
  chr_df <- chr_df[, keep_chr, drop = FALSE]
  chr_file <- write_data_parquet("chr", "county", 2025L, chr_df, "GEOID", level_ids_map[["county"]])
  for (m in unlist(chr_meta$measures)) {
    fi <- chr_meta$fields[[m]]
    add_variable(
      var_id = m,
      label = fi$label,
      topic = fi$group %||% "Health outcomes",
      source_id = "chr",
      avail_entry = list(level = "county", year = 2025L, file = chr_file, column = m, boundary = "county2024"),
      format = fi$format,
      unit = fi$unit,
      flag = fi$pool$flag,
      pool = fi$pool,
      ageAdjusted = fi$ageAdjusted
    )
  }
  legacy_map[["chr_counties_2025"]] <- list(
    level = "county",
    source = "chr",
    year = 2025L,
    defaultVar = unlist(chr_meta$measures)[[1]]
  )
}

# 4e. MARIS 2020 Census county & school district layers (when present, e.g. MS)
CENSUS_TOPICS <- list(
  population = "Demographics",
  population_2010 = "Demographics",
  adults = "Demographics",
  black_pct = "Demographics",
  white_pct = "Demographics",
  density = "Demographics",
  housing_units = "Physical environment",
  vacant_pct = "Physical environment",
  poverty_pct = "Social & economic",
  below_poverty = "Social & economic",
  children_below = "Social & economic",
  seniors_below = "Social & economic",
  white_poverty_pct = "Social & economic",
  black_poverty_pct = "Social & economic",
  hispanic_poverty_pct = "Social & economic"
)

prefix_pool <- function(pool) {
  if (is.null(pool)) return(NULL)
  out_pool <- pool
  for (k in c("numerator", "denominator", "weight", "flag")) {
    if (!is.null(out_pool[[k]])) out_pool[[k]] <- paste0("census_", out_pool[[k]])
  }
  out_pool
}

census_county_layers <- intersect(
  c("census_county_housing_2020", "census_county_density_2020", "census_county_poverty_2020"),
  names(layer_by_id)
)
if (length(census_county_layers) > 0 && "county" %in% names(level_ids_map)) {
  add_source(
    id = "census_2020",
    name = "2020 Census (MARIS)",
    shortName = "Census 2020",
    credit = "MARIS · U.S. Census Bureau",
    vintage = "2020"
  )
  county_ids <- level_ids_map[["county"]]
  merged <- data.frame(GEOID = county_ids, stringsAsFactors = FALSE)
  county_measures <- list()

  for (lid in census_county_layers) {
    lmeta <- layer_by_id[[lid]]
    lsf <- st_read(file.path(out, lmeta$file), quiet = TRUE)
    ldf <- st_drop_geometry(lsf)
    ldf$GEOID <- as.character(ldf$id)
    idx <- match(county_ids, ldf$GEOID)
    fmap <- list()
    for (col in setdiff(names(ldf), c("id", "name", "GEOID"))) {
      pref <- paste0("census_", col)
      fmap[[col]] <- pref
      if (!pref %in% names(merged)) merged[[pref]] <- ldf[[col]][idx]
    }
    lvars <- list()
    for (m in unlist(lmeta$measures)) {
      pref <- paste0("census_", m)
      lvars[[length(lvars) + 1]] <- list(var = pref, year = 2020L)
      if (is.null(county_measures[[pref]])) {
        county_measures[[pref]] <- list(raw = m, fi = lmeta$fields[[m]])
      }
    }
    legacy_map[[lid]] <- list(
      level = "county",
      year = 2020L,
      defaultVar = paste0("census_", unlist(lmeta$measures)[[1]]),
      vars = lvars,
      fieldMap = fmap
    )
  }

  census_county_file <- write_data_parquet("census_2020", "county", 2020L, merged, "GEOID", county_ids)
  for (pref in names(county_measures)) {
    raw <- county_measures[[pref]]$raw
    fi <- county_measures[[pref]]$fi
    add_variable(
      var_id = pref,
      label = fi$label,
      topic = CENSUS_TOPICS[[raw]] %||% "Demographics",
      source_id = "census_2020",
      avail_entry = list(level = "county", year = 2020L, file = census_county_file, column = pref, boundary = "county2024"),
      format = fi$format,
      unit = fi$unit,
      pool = prefix_pool(fi$pool)
    )
  }
}

if ("county_boundaries_2015" %in% names(layer_by_id) && "county" %in% names(level_ids_map)) {
  legacy_map[["county_boundaries_2015"]] <- list(level = "county", vars = list())
}

if ("census_school_districts_2020" %in% names(layer_by_id) && "school_district" %in% names(level_ids_map)) {
  add_source(
    id = "census_2020",
    name = "2020 Census (MARIS)",
    shortName = "Census 2020",
    credit = "MARIS · U.S. Census Bureau",
    vintage = "2020"
  )
  lmeta <- layer_by_id[["census_school_districts_2020"]]
  lsf <- st_read(file.path(out, lmeta$file), quiet = TRUE)
  ldf <- st_drop_geometry(lsf)
  sd_ids <- level_ids_map[["school_district"]]
  sd_df <- data.frame(GEOID = as.character(ldf$id), stringsAsFactors = FALSE)
  fmap <- list()
  for (col in setdiff(names(ldf), c("id", "name"))) {
    pref <- paste0("census_", col)
    fmap[[col]] <- pref
    sd_df[[pref]] <- ldf[[col]]
  }
  sd_file <- write_data_parquet("census_2020", "school_district", 2020L, sd_df, "GEOID", sd_ids)
  sd_vars <- list()
  for (m in unlist(lmeta$measures)) {
    pref <- paste0("census_", m)
    fi <- lmeta$fields[[m]]
    sd_vars[[length(sd_vars) + 1]] <- list(var = pref, year = 2020L)
    add_variable(
      var_id = pref,
      label = fi$label,
      topic = CENSUS_TOPICS[[m]] %||% "Demographics",
      source_id = "census_2020",
      avail_entry = list(level = "school_district", year = 2020L, file = sd_file, column = pref, boundary = "school2020"),
      format = fi$format,
      unit = fi$unit,
      pool = prefix_pool(fi$pool)
    )
  }
  legacy_map[["census_school_districts_2020"]] <- list(
    level = "school_district",
    year = 2020L,
    defaultVar = paste0("census_", unlist(lmeta$measures)[[1]]),
    vars = sd_vars,
    fieldMap = fmap
  )
}

# ---- 5. Write geo/catalog.json and move staged files into place --------------
geo_catalog <- list(
  version = 1L,
  region = list(id = ctx$id, name = ctx$name),
  levels = unname(levels),
  sources = sources,
  variables = unname(lapply(var_order, function(k) var_index[[k]])),
  legacyMap = legacy_map
)
write_j(geo_catalog, file.path(stage, "geo", "catalog.json"))

# Replace geo/ and data/ atomically inside <out>.
for (sub in c("geo", "data")) {
  dest <- file.path(out, sub)
  unlink(dest, recursive = TRUE)
  dir.create(dest, recursive = TRUE, showWarnings = FALSE)
  # Copy staged tree cleanly (file.rename can fail across volumes on /tmp -> Workspace).
  src_files <- list.files(file.path(stage, sub), recursive = TRUE, full.names = FALSE)
  for (rel in src_files) {
    target <- file.path(dest, rel)
    dir.create(dirname(target), recursive = TRUE, showWarnings = FALSE)
    stopifnot(file.copy(file.path(stage, sub, rel), target, overwrite = TRUE))
  }
}
unlink(stage, recursive = TRUE)
message(sprintf("geo-catalog %s: %d levels, %d sources, %d variables",
                ctx$id, length(levels), length(sources), length(var_order)))
