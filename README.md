# rumb

A field GIS that runs entirely in your browser: maps, spatial SQL and cluster
statistics, with no server, no install and nothing uploaded. It talks to
other servers only for the web services you add. Open it from
[GitHub Pages](https://jossammil.github.io/rumb/), drop in your own files, and
keep working offline. It opens on all 878 Mississippi census tracts with ACS
poverty and CDC PLACES measures, plus a library of 33 public layers to stack
over them: facilities, districts, 2020 Census tables and County Health Rankings.
Every other state and DC is a click away (the region tag by the wordmark), with
the same tract measures and County Health Rankings for its counties. rumb is named for the rhumb line, a
navigator's course of constant bearing. It was called Field Atlas (repository
`bgis`) before November 2026. *Frankensteined by MillJS.*

![rumb in the Field Terminal theme: County Health Rankings uninsured rates with fire stations stacked on top and a 25-mile radius filter around Jackson](design/screens/stage-parity/12-filter-radius.jpg)

## What it does

- **A desktop GIS workspace.** A menu bar (Project, Edit, View, Layer,
  Select, Vector, Analysis, Web, Help), a toolbar, and docked panels around
  the map, as in QGIS.
  - Panels: Layers, Browser, Data, Properties, Toolbox, Analysis, Filter,
    Identify, Compare, Table, SQL and a Log of every message.
  - Drag a panel's tab to another dock, split a dock with its ⋯ menu, fold a
    dock to its tabs, and drag or arrow-key the dividers. The layout is kept
    for your next visit. Layouts 1–4 (Workstation, Compare, Data and SQL, Map
    only) set it back.
  - Map tools on the toolbar: pan, identify, select (click features, drag
    a box, draw freehand, click a polygon's corners, or a circle from its
    center) and measure.
  - Bookmarks: named views, saved with the project.
  - The status bar shows the cursor position, a scale you can type (1:24000),
    the zoom, the CRS, timings, whether the project is saved, and new
    messages.
  - **Full screen** (the toolbar button beside Layout, **View ▸ Full screen**,
    or **Ctrl+Alt+F**) hides the browser's bars on computers and Android.
    On iPhone and iPad, Safari cannot keep pages full screen while you type,
    so the button points to Share › Add to Home Screen instead.
  - **Map overlays** (**View ▸ Hide map overlays**, **Ctrl+Alt+O**, or
    **Appearance**) hide or show the map title, legend, zoom/scale controls,
    and attribution individually or all at once for a clean canvas.
  - On a phone, one panel at a time, picked along the foot.
- **Maps.** Choropleths of any numeric field (graduated), colors by category,
  proportional symbols, rules, or a single color, picked QGIS-style: a
  renderer, then its field.
  - Classes: quantile, equal interval, natural breaks (Jenks), standard
    deviation, pretty breaks, geometric interval or manual breaks, with 2 to
    12 classes, or unclassed (each value its own color along the ramp).
  - A class table: each class's color, upper break, legend label, whether it
    is drawn, and its count, over a histogram whose breaks you drag (or move
    with the arrow keys).
  - 37 color ramps: rumb's own, the viridis family, and ColorBrewer's
    sequential and diverging ramps, each reversible, or a custom ramp from
    two or three colors.
  - Categories: text or whole-number fields, up to 50 values listed, each
    with its own color and label; values can be hidden or merged into
    Other. Palettes: Okabe–Ito (color-blind safe) and four ColorBrewer sets.
  - Legend numbers: decimals, thousands separators, a prefix and a suffix.
  - Proportional symbols: a number field sizes each point, or a circle at
    the centre of each area, from the smallest value at the smallest size to
    the largest at the largest, scaled by area (or Flannery's area, or
    radius). The legend shows nested circles. Layer look ▸ Size by adds sizes
    to any other renderer, such as graduated colors.
  - Rules: each rule tests up to four conditions, joined by "and" or "or",
    and can set its points' size.
  - Symbols: nine point shapes (circle, square, triangle, diamond, star,
    cross, x, pentagon, hexagon) that rotate; outline color, width and
    opacity; solid, dashed, dotted or dash-dot outlines and lines; round,
    flat or square line ends.
  - Styles: copy a layer's look, labels and symbology and paste it on
    another layer (Layer menu, a layer's menu, or Symbology ▸ Styles), or
    save it with the project to use later. Parts that name a field the other
    layer lacks are left out, and rumb says which.
  - Click a tract to inspect its estimate, ACS 90% margin of error and
    denominator. Its neighbors are dashed on the map.
  - Find a feature by name, county or ID with **F** or the palette.
  - Export a PNG with its title, legend and credits.
- **States.** Click the region tag (MS) or choose **Change state…** in the
  palette to open any of the 50 states and DC. Each has its tracts with ACS
  S1701 poverty, the ACS profile and CDC PLACES tables, 2020 centers of
  population, an outline and a backdrop, and County Health Rankings 2025 for
  its counties. The 32 MARIS layers are Mississippi's only. Share links and
  projects remember their state and reopen it; **Download for offline** keeps
  the open state.
- **The whole country.** **United States (counties)** holds all 3,144
  counties, with neighbors across state lines, and every statistic runs on
  them. Its library adds **All U.S. tracts**: the 84,415 tracts of every
  state, drawn from map tiles from zoom 5. They can be styled, classified
  and clicked, and a tract's **Open <state>** opens its state at the same
  place.
- **Layers.** A layer tree, as in QGIS: stack several layers, drag them to
  reorder, put them in groups, hide and remove them.
  - Each row has a visibility box and its legend under its name. A group's
    box hides all its layers; groups fold and rename in place.
  - Right-click a layer (or its ⋯) to zoom to it, open its properties or
    attribute table, rename, duplicate, export, show its feature count, move
    it or group it. Alt+↑/↓ moves the selected layer, F2 renames it.
  - Points always draw above areas; the order decides which areas cover
    which.
  - **Add data** (**Ctrl+Alt+N** or **N**) opens a unified dialog with four
    tabs: **By boundary** (pick State, Counties, Census tracts, or Districts
    and multi-select variables across ACS, CDC PLACES, County Health Rankings,
    and 2020 Census), **By variable** (search across all catalog indicators
    and add via level · year availability chips), **Reference layers**
    (facilities, point/line layers, and tile layers), and **Import** (local
    files and web services). Boundary layers load only the requested Parquet
    columns and expose `geo_<level>`, `catalog`, and per-layer joined views
    in DuckDB SQL; add or remove variables anytime from **+ Variables** on a
    layer row, **Properties ▸ Fields**, or **Symbology**.
  - **Properties** (**S**) for the current layer, in five tabs:
    - Symbology: single symbol, categorized, graduated, or rule-based (each
      feature takes the first rule it matches; "everything else" catches
      the rest), or proportional symbols, with the ramp, class table,
      histogram and legend numbers above; the look: color, size, point
      shape and rotation, size by a field; and saved styles.
    - Labels: a field or a text such as `{name} ({city})`, size, colors,
      halo, placement, zoom range, overlap and a priority field.
    - Rendering: opacity, outline width, color, opacity and dashes, line
      ends, and the zoom range the layer shows in.
    - Fields: aliases (used in legends, popups and tables), hidden fields,
      and which fields a popup lists.
    - Source: what the layer is, its CRS, extent, feature count and SQL.
  - **Attribute table** (toolbar, Layer menu, or a layer's menu): one tab
    per layer in the bottom dock.
    - Click a header to sort; its filter button filters by range or text,
      with missing values kept, dropped or alone, AND or OR, and shows a
      histogram and statistics, or value counts.
    - Search every field; show only the selected rows or those in view.
    - Rows and the map's selection follow each other. Double-click (or
      Enter) zooms to a feature; arrow keys, and ‹ › in Identify, step
      through the rows and pan to each.
    - Export the rows shown as CSV.
  - Point layers can also be drawn as hexagon bins (flat or as 3D columns,
    classed by count, with a popup listing each hexagon's points) or as a
    heatmap. **V** tilts the map, and 3D columns tilt it for you.
  - Clicking a feature of another layer opens a popup from its catalog
    fields.
  - The legend lists every shown layer.
- **Filters.** Keep what lies within a radius of a point (**C**), within a
  distance of the selection (**B**), or inside an area you draw (**D**).
  - Everything else is dimmed or hidden.
  - Counts per layer and the nearest features are listed.
  - Filtering runs in the page, offline, in the state's own projection.
- **Selections, counts and pooled measures.**
  - Shift-click to select several areas, or use the map's select tools.
  - Select ▸ Select by expression (a condition built from the field list
    and each field's values) and Select by location (features that
    intersect, lie within, contain or lie near another layer's). Each makes
    a new selection, adds to it, removes from it, or keeps what is selected
    and matches. Invert, clear and zoom to the selection; up to 50,000
    features are selected at once.
  - The inspector pools rates over the selection, its neighbors and both.
    It sums counts, then divides, and leaves out suppressed values.
  - **Q** counts the map's points in each area as new fields, with rates
    per 10,000 people where there is a population field.
- **Field tools.**
  - Measure distance and area (**M**).
  - Show your location (**G**).
  - Type a coordinate in the palette to go there.
- **Sharing and exports.**
  - **U** copies a share link that carries the map but no data.
  - **W** exports a layer, filtered or not, as CSV, GeoJSON or GeoParquet.
  - **P** opens the quick report: one letter page to print or save as a PDF.
- **Print layouts.** Project ▸ Print layout… (or **5**) puts a page beside
  the map, from one of four templates: portrait, landscape with the legend
  at the side, poster, or a report page with text.
  - The page holds a map frame, a locator map, a title and subtitle, text,
    the legend, a scale bar, a north arrow, an image or logo, credits and
    the date. Drag them, resize them by their handles or with the arrow
    keys (Shift for 5 mm); they snap to the margins, the page's centre and
    each other (hold Alt not to). Letter, Legal, Tabloid, A4, A3 or a size
    you type, either way round.
  - The map frame is a live map. It follows the main map until you pan or
    zoom inside it, or holds a scale you type (1:24,000); "Set to map view"
    and "Zoom map to frame" match the two. The locator map shows the frame
    on the region's base map.
  - Maps print in paper colours, whatever the theme, unless you choose the
    theme's. Save as **PDF**, with real text in Helvetica or Times and the
    legend, scale bar and north arrow as shapes, or as **PNG**, at 150, 300
    or 600 dpi.
  - Before saving, a list names what will not print well: an item past
    the page's edge, a legend or text that does not fit its box, a map that
    did not finish loading, characters the PDF's fonts lack.
  - Layouts are kept with the project, in its history and `.rumb` files.
- **Publish a map.** Project ▸ Publish… puts a map on the web two ways.
  - A **viewer link**: rumb with only the map, its title, legend, a list of
    layers to show or hide, and popups. Nothing can be changed, and nothing
    is saved in the visitor's browser. The legend and layer list can be
    left out. The map travels in the link after `#`, as a share link's does,
    so nothing is uploaded; layers that stay on your device (imports, edits,
    SQL) are not in it, and the dialog says so.
  - **Embed code**: an `<iframe>` of that link at the size you choose, with a
    title for screen readers.
  - A **web map package**: a zip of static files that any web server can
    host (GitHub Pages, say), with every layer's features at full detail,
    imported and edited ones too, its legend and popups, in paper colours.
    It has its own small viewer (MapLibre and PMTiles, about 450 KB
    compressed) and asks nothing of rumb's site, except the national tract
    tiles, which it links to. Rasters go in as one picture each, up to
    4,096 pixels a side. The dialog shows the size first and warns above
    100 MB; README.txt in the zip says how to host it.
- **Tract data for analysis.** Beyond ACS poverty, tracts carry 15 ACS
  2020–2024 profile covariates with their margins of error, all 40 CDC
  PLACES 2025 health estimates with 95% intervals, and 2020 Census centers of
  population. They load only when a field needs them.
- **Spatial statistics** (**A**), each checked against R:
  - **Clusters and outliers**: global Moran's I and Local Moran (LISA), also
    **bivariate** (a measure against neighbors' values of another) and
    **EB-adjusted** for rates on small populations.
  - **Hot and cold spots** (**H**): Getis–Ord Gi* binned at 90, 95 and 99%
    confidence, by the normal approximation or permutations, with General G
    and Geary's C.
  - **Rate clusters**: Kulldorff's spatial scan (Poisson), with Monte Carlo
    p-values and secondary clusters, drawn as circles on the map.
  - **Regression**: OLS with GeoDa's diagnostics (VIF, condition number,
    Jarque–Bera, Breusch–Pagan, residual Moran's I, LM-lag and LM-error
    with robust forms); spatial lag and spatial error models by maximum
    likelihood, with impacts; Poisson and negative binomial models of counts
    with a population offset and rate ratios. Residuals map, chart and
    become fields.
  - **Point patterns**: average nearest neighbor, Ripley's L with a random
    envelope, and the mean and median centers, standard distance and
    deviational ellipse.
  - **Neighbors**: queen or rook contiguity, k nearest, a distance band or
    inverse distance, measured between centers of population. For the
    national counties, contiguity can leave out links across water.
  - The whole state, one county or the current map extent as the study area;
    99 to 9,999 permutations with a fixed seed; optional Benjamini–Hochberg
    adjustment. **Export statistics** writes every result and setting to CSV.
  - **On the GPU**: large permutation tests (local Moran, bivariate Moran,
    Gi*) and large scans run on the graphics card where the browser has
    WebGPU, with exactly the p-values the CPU gives. Results say where they
    were computed; "Use the GPU for large tests" in Test settings turns it
    off.
- **Rates and reliability.** **Smooth a rate…** adds empirical Bayes,
  spatial empirical Bayes and window rates, excess risk and exact Poisson
  limits as new fields. **Hatch unreliable estimates** stripes ACS estimates
  with a margin over 40% of the estimate and rates on fewer than 20 events.
- **Access and density.** **Access to facilities…** adds the miles to the
  nearest facility, the count within a distance, and an E2SFCA access ratio
  per 10,000 people, from each area's center of population. **Density
  surface…** turns a point layer into a kernel density layer. Access can
  also draw a line from each area to the facilities in its catchment.
- **Links and flows.** **Show the links on the map** (in the analysis
  settings) draws the active spatial weights between area centers. **Flows
  from a table…** turns an imported origin–destination table (area ids or
  coordinates, with an optional value for width) into curved arcs from each
  origin to its destination.
- **Compare areas.** Rank polygons on two or three weighted indicators, with
  a linked map, scatterplot and table, and each area's percentiles,
  contributions and uncertainty.
- **Processing toolbox.** Vector ▸ Toolbox (or Analysis ▸ Toolbox) lists
  every tool, searchable and grouped, each with a form; rumb's own analysis
  tools are listed there too.
  - Overlay: buffer, clip, intersection, difference, union, dissolve (by a
    field), merge layers.
  - Geometry: centroids or points on surface, convex hulls, bounding boxes,
    simplify, multipart to singlepart, fix geometries, add area, length and
    x/y fields.
  - Joins and extraction: join attributes by location (the first match, a
    count, sum, mean, minimum or maximum, or the nearest feature and its
    distance), join by a field, extract by expression or by location.
  - Generators: square or hexagon grids, random points, Voronoi polygons and
    Delaunay triangles.
  - Field calculator: a new or replaced field from a DuckDB expression, with
    `$area_sqmi`, `$length_mi`, `$x`, `$y` and the like measured in the
    state's projection.
  - Distances and areas are measured in the state's projection (Mississippi
    East, EPSG:3814, for Mississippi). Each tool can run on the selected
    features only. Its result is a new layer and table, so it can be styled,
    queried, exported and used by the next tool; the Log keeps the SQL that
    ran, and History reopens a run's form to change it and run it again.
    Buffer, Dissolve and Join by location are checked against R's sf.
- **Editing.** Layer ▸ New layer makes an empty layer of points, lines or
  areas with the fields you choose (text, whole number, decimal, date,
  yes/no); Layer ▸ Make an editable copy copies a layer with features (a
  library layer itself stays as it is).
  - Turn editing on with the pencil on the toolbar (Edit ▸ Toggle editing).
    Add features by clicking on the map, and a form asks for their
    attributes. Click a feature to drag its corners, drag a midpoint to add
    a corner, right-click a corner to delete it, or drag the whole feature
    (all its parts) to move it. Delete, copy and paste work too.
  - Snapping to the vertices and edges of the visible layers (12 pixels),
    with undo and redo inside the session; double-click a cell in the
    attribute table to change it.
  - Save edits checks every shape with `ST_IsValid` first and names the ones
    that are not valid. A save is a step of the project's undo and history,
    and the layer's table in Data and SQL follows it.
- **Rasters.** Raster ▸ Add a GeoTIFF file (or drop one) adds elevation,
  imagery or any gridded data; Raster ▸ Add a GeoTIFF from a URL, or a
  `.tif` address in the Browser panel, reads a cloud-optimized GeoTIFF from
  a server by range requests, a piece at a time.
  - Files are read where they are, not loaded whole, and drawn through a
    worker that picks the overview for the zoom and reprojects to the map:
    longitude/latitude, Web Mercator, UTM and the state plane and other
    projections rumb knows. A file that does not say its coordinate system
    asks for it.
  - Layer Properties ▸ Symbology draws one band through a colour ramp
    (stretched over the 2nd to 98th percentile, the minimum and maximum, the
    data type's range or values you type), three bands as a colour picture,
    or a hillshade of an elevation band with the sun where you put it.
    Nodata is transparent; a raster can draw under the areas or over them.
  - **3D terrain**: an elevation band in metres lifts the map, seen when it
    is tilted, with a height scale.
  - The Identify tool shows every band's value where you click.
  - Raster ▸ **Zonal statistics** gives each area the count, sum, mean,
    minimum, maximum and standard deviation of a band over the cells whose
    centres are inside it; **Sample raster values** adds each band's value
    at points. Both are toolbox tools, checked against R's terra.
  - Raster files are kept with the project in this browser and in `.rumb`
    files.
- **Spatial SQL.** DuckDB with its spatial extension, in your browser.
  - Import by picking or dropping files: CSV and text (with x/y or WKT
    columns found for you), Excel (.xlsx), Parquet and GeoParquet, GeoJSON,
    TopoJSON and Esri JSON, Shapefile (loose or zipped), GeoPackage, KML and
    KMZ, GPX, FlatGeobuf, GML and DXF. A file with several layers asks which
    to import; one without a coordinate system asks for it, from a short
    searchable list, and checks the answer lands on the map.
  - Check a join to the tract GEOIDs before mapping it, and count points by
    tract.
  - Map any query that returns geometry or a GEOID, or export it to CSV.
- **Web services.** The **Browser** panel (Web ▸ Add a web service…) connects
  to ArcGIS REST (a services root, folder, MapServer, FeatureServer, layer or
  ImageServer), WMS, WMTS, OGC API – Features and XYZ tile addresses, and
  lists public presets: USGS National Map basemaps and hydrography, Census
  TIGERweb, NOAA weather and radar, and USGS water data. A preset is only
  contacted when you open it.
  - Map and image services draw as picture layers, as a basemap under
    everything or over the areas, with the server's legend.
  - Feature layers come **In view** (fetched again as the map moves, up to
    4,000 features) or by **Download** (up to 50,000, with an optional
    filter), which copies them into the project for the table, tools and
    exports.
  - Links and projects carry web layers by their address; a link that uses
    them says which servers it will contact.
- **Export layers** as GeoPackage, Shapefile (zipped), KML, FlatGeobuf,
  GeoJSON, CSV or GeoParquet: all features, the ones a filter keeps, or the
  selection. GeoPackage, Shapefile, FlatGeobuf and CSV can be in another
  coordinate system (state plane, UTM, Albers and others).
- **Projects.** Your work is kept in this browser as you go, and reopens
  next time. **Project ▸ Projects on this device** lists them (open, rename,
  duplicate, delete to a 30-day trash) and can ask the browser to keep
  them. **Version history** keeps a version before a layer is added or
  removed and every few minutes while you work (the latest 50); restore any
  of them. **Edit ▸ Undo** (Ctrl/⌘ Z) names what it undoes. **Save a
  project file** writes a `.rumb` file (a ZIP) with your imported files,
  reference data, settings, SQL and results, to move or share; **Open a
  project file** restores it. Field Atlas `.bgis` projects still open.
  **Project ▸ Reset rumb…** (also in **Projects on this device**) clears
  rumb's autosaved projects, version history, imported files and browser
  settings and returns to the default Mississippi workspace (with an option to
  also clear cached offline files); other apps on the same host and exported
  `.rumb` files are untouched.
- **Offline.** Install it as an app, or choose **Download for offline** in the
  palette. The map, SQL and statistics then work with no network. Web
  service layers are not kept offline; download their features first.
- **Themes for the conditions you work in.**
  - **Workstation** (plain greys, a blue accent, the system's font) is the
    default. It follows your system's light or dark setting, or pin either.
  - **Field Terminal**: amber and phosphor on black.
  - **Terminal · Night** turns everything, the map included, dim red, to keep
    night vision.
  - **Terminal · Daylight** is high contrast for sunlight.
  - **Tactical HUD**, **Rugged Field Kit** and **Starship**, Plank's console
    theme.
- **Keyboard first.** Ctrl/⌘ K opens a command palette that runs any command,
  switches layers and measures, changes theme and jumps to places. Single
  keys reach every tool, and F10 reaches the menu bar.
- **A little motion, if you want it.** On the first visit after an update, a
  boot screen draws a contour field and logs each step of loading, with
  timings. Changed readouts scramble into place. Both stay off when your
  system asks for reduced motion, and Appearance › Motion turns them off.

## Use it

Open [rumb](https://jossammil.github.io/rumb/). The tract map appears first; the
SQL engine (DuckDB, about 59 MB) and the statistics code load only when you
first use them. Drop data files or a `.rumb` project anywhere on the page.
Press **?** for help, or Ctrl/⌘ K and start typing.

## Keyboard

| Key | Does |
| --- | --- |
| Ctrl/⌘ K, Ctrl+Shift+P, or `:` | Command palette: commands, layers, measures, themes, places, coordinates |
| Ctrl+\`, Ctrl+Shift+\` | Focus next / previous pane |
| Ctrl+Alt+← / → | Previous / next tab in the focused pane |
| Ctrl+1…5 or 1…5 | Layouts: Workstation, Compare, Data and SQL, Map only, Print |
| Ctrl+Alt+F | Full screen |
| Ctrl+Alt+O | Hide or show all map overlays (title, legend, zoom/scale, attribution) |
| F10 | The menu bar (arrow keys move through it) |
| Ctrl+Alt+L / S / A / I | Layers, layer properties, spatial analysis, inspector |
| Ctrl+Alt+T / Q / B / X / P | Attribute table, SQL editor, Browser, Toolbox, Print layout |
| Ctrl+Alt+D | Connect to DENR (two-way R workspace bridge over BroadcastChannel) |
| Ctrl+Alt+N, Ctrl+Alt+↑ / ↓ | Add a layer from the library; layer above / below (or N, J / K) |
| Alt+↑ / ↓, F2 | In the Layers panel: move the layer, rename it |
| Ctrl+Alt+R / H | Run spatial analysis; find hot spots (or R, H) |
| Ctrl+Shift+F or F or `/` | Find a feature |
| C, B, D, X | Radius filter, buffer the selection, draw an area, clear the filter |
| Q | Count the map's points in each area |
| Ctrl+Alt+M / G / V | Measure, locate, tilt 3D (or M, G, V) |
| Ctrl+0 or 0, +, − | Fit the layer, zoom in, zoom out |
| I, O, Ctrl/⌘ S | Import data, open a project file, save a project file |
| Ctrl/⌘ Z, Shift Ctrl/⌘ Z | Undo, redo (not in a text box, which keeps its own) |
| Ctrl+Alt+E / U, W, P | Export PNG, copy share link, export layer data, quick report (or E, U, W, P) |
| Ctrl+, or T | Appearance and map overlays; next theme |
| Ctrl+Alt+K, Alt+Shift+K, or `?` | About rumb and the shortcuts |
| Esc | Close a panel or dialog; stop a drawing tool; leave a text box |

Shift-click adds features to the selection. While measuring or drawing,
Enter finishes and Backspace removes the last point.

While a layer is being edited, Ctrl/⌘ Z and Shift Ctrl/⌘ Z undo and redo
inside the session, Delete or Backspace deletes the open features, Ctrl/⌘
C and V copy and paste them, Shift-click opens another feature too, and Esc
closes the open features.

Single keys work when the cursor is not in a text box.

## Data and methods

The 2020–2024 ACS five-year S1701 estimates use the population for whom poverty status is determined. Zero-denominator tracts have unavailable rates. The regional display uses simplified boundaries. The canonical GeoParquet and the rook and queen graphs use full-resolution 2024 TIGER/Line tract polygons. Reference geography and analysis weights stop at the Mississippi state boundary. The [Census source manifest](public/data/ms/sources.json) records the variables, original sources, preparation versions and checksums. The backdrop uses public-domain [Natural Earth](https://www.naturalearthdata.com/) geography. What each field means, and which files make up the region, is in its [catalog](public/data/ms/catalog.json).

The statistics, their formulas, references and the R checks for each are in [METHODS.md](METHODS.md). In brief: clustering uses row-standardized weights (contiguity, k nearest, a distance band or inverse distance). Each run excludes missing measurements, zero denominators and areas with no eligible neighbors. The scatterplot locates each eligible area by its standardized measure and the mean of its neighbors' standardized measures. Observed local Moran statistics use GeoDaLib and sample variance. Global inference shuffles labels. Local inference holds the focal value fixed and samples neighbor values without replacement. The two-sided permutation tests count ties around the appropriate null expectation and use the plus-one correction. The default is 999 permutations with seed 12345, alpha 0.05. Optional Benjamini–Hochberg adjustment applies across tested local areas. The ACS margin of error describes survey sampling uncertainty. The permutation test conditions on the published estimates.

The comparison uses complete cases across all enabled indicators. Each percentile equals the number of lower values divided by the eligible count minus one. Constant fields receive 0.5. A lower-values direction uses one minus the percentile. Positive weights sum to 100. Scores are rounded to one decimal before competition ranking. Raw values at their median fall in the high half of their axis. Eight Mississippi tracts lack a complete default pair and remain visible as unranked. Tract PLACES estimates represent adults and carry 95% confidence intervals. These descriptive rankings use point estimates. [CDC PLACES 2025 tract data](https://data.cdc.gov/d/yjkw-uj5s) · [CDC methodology](https://www.cdc.gov/places/methodology/index.html)

**Library layers.**
- **Sources.** 32 come from MARIS (Mississippi Automated Resource
  Information System) downloads, every one traced to its public URL.
  County Health Rankings 2025 is filtered to Mississippi's 82 counties. The
  [layer library](public/data/ms/layers/library.json) records each source's
  URL and checksum, use terms and vintage.
- **Vintage.** Some date from 1995 to 2010; each shows its year.
- **Roads.** The numbered routes in the backdrop are 2024 Census TIGER/Line
  roads.

**Distances, filters and counts.**
- Distances, filters, buffers and measurements are straight lines in
  Mississippi Transverse Mercator (EPSG:3814), in miles, as in map_pdo. Other
  states use a transverse Mercator centred on the state (scale error at most
  ±0.26%, in Texas); Alaska uses Alaska Albers (EPSG:3338). A
  feature is kept when any part of it lies within the distance.
- Point counts leave out points on a boundary, as ST_Within does.
- Both use the simplified display geometry. A point within a few metres of
  a boundary can land differently from a count on full geometry; the SQL
  view's **Count points by tract** gives the exact one.

**Classes.**
- Natural breaks are Fisher's optimal classes, as in R's classInt.
- Standard-deviation classes are one standard deviation wide, centred on the
  mean.
- Pretty breaks are base R's `pretty()` (round numbers 1, 2 or 5 times a
  power of ten apart), so a legend can show a few more or fewer classes than
  asked for.
- Geometric intervals are equal steps of the logarithm; a field with zero or
  negative values falls back to equal intervals and the panel says so.

**Pooled measures.** They sum each area's numerator and denominator and
then divide. Areas the source suppressed, or that lack either count, are
left out and reported as reduced coverage.

To rebuild the data or check a result against R, see the [reproducibility guide](REPRODUCIBILITY.md).

## How it stays fast

- The first map needs about 1.8 MB of JavaScript (MapLibre is most of it) and
  1 MB of display geometry. DuckDB, GeoDaLib, jsts and zip.js are separate
  files loaded on first use; `dist/bundle-report.txt` lists what each file
  holds.
- Statistics run in a worker that stays alive between runs, so the page keeps
  drawing while 9,999 permutations run. With WebGPU, local Moran at 9,999
  permutations on 9,129 areas takes about 2 s instead of 15, and a scan of
  the same areas at 999 replicates about 2 s instead of 21 (Apple M-series,
  `scripts/benchmark-gpu.mjs`). The f32 results the GPU can't settle are
  recomputed on the CPU in f64, so the p-values are the same either way.
- Distance searches (nearest neighbors, bands, scans, access, density) look
  only at nearby points through a grid index, with the same results as
  comparing every pair.
- The national tract map reads its tiles from one 37 MB file, and a field's
  values from a 20 MB file, a column at a time, by range requests. Coloring
  all 84,415 tracts takes about 150 ms.
- DuckDB reads local files through browser file handles, so it reads only the
  parts of a large file a query needs.

A production build in headless Chrome on an Apple M2 Max (64 GB RAM) gave these
results with synthetic point GeoParquet. Times are from one run. "Read" counts
bytes requested from the point file, not from the reference tract file.

| Input | Rows | Register | Sum by category, all rows | Spatial join, first 50,000 points |
| --- | ---: | ---: | ---: | ---: |
| 49.99 MB | 924,548 | 0.03 s | 0.18 s, 1.26 MB read | 0.85 s, 1.17 MB read |
| 499.96 MB | 9,245,477 | 0.15 s | 1.63 s, 12.57 MB read | 0.90 s, 1.17 MB read |

The spatial query returned one result per tract and counted 39,670 points inside tracts in both files. During both queries the page kept receiving animation frames; the longest gap was 17 ms. These figures come from the Field Atlas baseline. To repeat them, run `Rscript scripts/benchmark-db.R <temporary-directory>`, then `npm run build`, `npm run serve` and `node scripts/benchmark-browser.mjs <temporary-directory>`.

## Limits

- A state is analysed on its own: weights, scans and models stop at its
  border. Across state lines, statistics run on the national counties
  (United States, 3,144 counties), whose distances are in CONUS Albers:
  within about 1.5% in the lower 48, but off by 13% at Anchorage and up to
  43% on Alaska's North Slope. Puerto Rico is not included.
- The national tract map (All U.S. tracts, 84,415 tracts from tiles, zoom 5
  and closer) is for viewing: it can be styled, classified and clicked,
  but statistics, filters, search and Compare run on the counties or on one
  state, and its inspector opens the tract's state at the same place.
  Keeping the national map offline downloads about 145 MB, and asks first.
- Outside Mississippi the GeoParquet for spatial SQL is simplified to about
  10 m, so a point within a few metres of a tract boundary can be counted in
  its neighbor. Mississippi's keeps full TIGER resolution.
- CDC PLACES 2025 lacks most measures for Kentucky and Pennsylvania, and the
  social-needs measures for nine states; those measures are not offered there.
  Connecticut's County Health Rankings layer uses its eight former counties,
  which carry the 2025 health measures, not its planning regions.
- Map layers from SQL and imports hold at most 50,000 features and 32 MiB of
  geometry; past that, shapes are simplified for display (about 50 m, then
  250 m, then 1 km), while SQL and exports keep the full shapes. The SQL
  preview shows 100 rows. Filter or aggregate large inputs first.
- A toolbox result holds at most 50,000 features; a tool that would make
  more stops and says so. Tools read the shapes the map holds (simplified
  ones are read again in full from their query), and union, dissolve and
  overlay work in longitude and latitude, while buffers, distances and the
  field calculator's measures use the state's projection. Delaunay takes up
  to 20,000 points.
- Editing works on one ring or part at a time: each hole and each part of
  a multipart feature is its own shape, moved together with the rest. There
  are no split, merge, reshape or trace tools, and no topological editing
  (a border two areas share moves on one of them only). Edits are kept when
  saved; unsaved edits are lost on reload. An editable layer's features are
  kept in the project, so a copy of a very large layer makes autosave and
  project files larger.
- Rasters are GeoTIFFs only (no NetCDF, HDF or JPEG 2000 files), and are
  for viewing, Identify, zonal statistics and sampling: there is no raster
  calculator, reclassification, resampling or raster export, and a
  raster is not part of SQL. 3D terrain expects heights in metres. Pictures
  are drawn with the nearest cell and elevation with bilinear sampling;
  reprojection is exact at 81 points of each tile and interpolated between
  them. A raster from a URL needs a server that lets browsers read it
  (CORS); rumb has no proxy. Raster files over 500 MB still work but make
  autosave and project files as large.
- A web map package holds the map as it is drawn: hexagons, heatmaps and
  arcs (drawn by deck.gl) are left out, and the dialog says so. A raster is
  one picture, so zooming past its detail blurs it, and a package has no
  Identify of pixel values. Web layers and the national tract tiles stay
  where they are, so the package needs those sites to answer, and a site
  that blocks other pages (CORS) shows nothing. A package must be opened
  through a web server, not as a file.
- A print layout has one map frame and one locator map, on one page (no
  atlas of a page per feature, grids or tables yet). PDF text uses the
  standard PDF fonts, which have Western European letters only: other
  characters print as their plain letter or "?", and the check before
  saving names them. Map frames are pictures in the PDF. A frame is drawn
  as large as the device's graphics allow (often 16,384 pixels a side,
  enough for Tabloid at 600 dpi); past that it is drawn at a lower dpi,
  and the check says so.
- The scan is purely spatial (no space-time), and there is no geographically
  weighted regression or Bayesian disease mapping. Distances, access
  included, are straight lines in the state's projection, not travel times.
- Spatial lag and error models need symmetric weights (not plain k nearest).
  Up to 2,500 areas they use the weights' eigenvalues; above, a Chebyshev
  approximation of the log-determinant with numerical-Hessian standard
  errors; they refuse above 20,000 areas. Ripley's
  L has no edge correction; the random envelope, drawn inside the same
  outline, carries the same bias.
- CDC PLACES values are model-based; patterns in them partly reflect CDC's
  model, and results on them say so. County Health Rankings suppresses
  death counts under 10, so those counties drop out of smoothing and scans.
- A spatial scan of tracts at windows up to 50% of the population takes
  about 5 seconds; the default is 25%. A scan past its work budget (window
  entries × replicates, 2 billion) does not run and suggests a radius or fewer
  replicates (999 or 99) instead; large states usually need a radius.
- The library's older layers keep their original vintages. Older MARIS
  districts get neighbors from tolerances (0.5 m), not exact shared vertices,
  and 911 service areas overlap.
- Share links carry the map, not data. Imported files, SQL and query layers
  stay on the device; save a project to pass those on. Links stay under
  8,000 characters, shortening a large selection or drawn area if they must.
- A project or share link that uses a newer palette or focuses a library
  layer will not open in builds from before November 2026. Nor will one
  that uses the statistics methods, weights or derived fields added later
  that month.
- Hexagon bins, heatmaps, arcs and links are drawn by deck.gl, about 880 KB
  more the first time one is used. The library's point layers are
  Mississippi's; elsewhere, including Delaware and the United States, hexagons
  and heatmaps need imported or SQL point layers. Flows read at most 10,000
  rows, and share links leave them out like every imported table. Access
  links past 50,000 area–facility pairs show each area's nearest facility
  only.
- Seeded permutation p-values changed once, in December 2026, when the
  tests moved to keyed random streams so the GPU could repeat them: the
  same seed in an older build gives slightly different p-values, and an
  area near the significance level can change class.
- The GPU takes local tests and scans only; global tests, point patterns,
  density surfaces and models stay on the CPU, as do areas with more than
  48 neighbors in a local test. Software WebGPU adapters are skipped, being
  slower than the CPU.
- MapInfo (.tab), File Geodatabase (.gdb) and OpenDocument (.ods) files are
  not read: the browser's GDAL cannot open them from dropped files. A
  Shapefile needs its .shx and .dbf. KML exports carry names and fields, not
  styles beyond each feature's color, and are always longitude and latitude,
  as are GeoJSON and GeoParquet.
- Web services are reached straight from your browser, with no proxy: a
  server that does not allow requests from other sites (CORS) cannot be
  used, and rumb says so. Secured services (tokens, sign-in) are not
  supported. Picture layers can be styled only by opacity; analysis needs
  features. WMS and WMTS layers must be offered in Web Mercator
  (EPSG:3857, or WMTS's GoogleMapsCompatible set).
- Everything stays on your device, except requests to web services you add,
  which send the server the area of the map you are looking at. Projects live in this browser's storage,
  which the browser may clear when space runs low unless you let it keep
  them (Projects on this device). A project file is the only way to move
  work to another browser. Undo covers the project's layers, styles,
  filters and settings, not SQL drafts or imported tables themselves.
- The service worker needs one online visit before offline use, and the
  browser may clear its cache when storage runs low unless it grants
  persistent storage.

## Development

Use Node.js 24 or later.

```sh
npm ci              # exact dependency versions
npm run dev         # build, rebuild on change, serve at http://127.0.0.1:4180/rumb/
npm test            # unit tests, including statistics checked against R
npm run build       # production build in dist/ (fetches and checks DuckDB's extensions)
npm run serve       # serve dist/ the way GitHub Pages does
npm run e2e         # browser checks; BROWSER=webkit for Safari's engine
```

The [developer guide](DEVELOPER-GUIDE.md) explains how the code fits together
and how to change it. The [reproducibility guide](REPRODUCIBILITY.md) rebuilds
the data and checks results against R. Pushes to `main` publish to GitHub Pages.

## Credits and licences

| Component | Licence | Used for |
| --- | --- | --- |
| [MapLibre GL JS](https://maplibre.org/) | BSD-3-Clause | The map, and the viewer of a web map package |
| [DuckDB-Wasm](https://github.com/duckdb/duckdb-wasm) and its parquet, json, spatial and excel extensions | MIT | Spatial SQL in the browser; Excel imports |
| [Apache Arrow](https://arrow.apache.org/) and FlatBuffers | Apache-2.0 | DuckDB result tables |
| [GeoDaLib](https://github.com/geodaai/geodalib) (`@geoda/lisa`) | MIT | Local Moran statistics |
| R packages [spdep](https://r-spatial.github.io/spdep/), [smerc](https://cran.r-project.org/package=smerc), [sf](https://r-spatial.github.io/sf/), [terra](https://rspatial.org/) and R itself | GPL-2 or later (sf also MIT; terra GPL-3 or later) | Reference values for the tests (not shipped; nothing is ported from them) |
| [JSTS](https://github.com/bjornharrtell/jsts) | EDL-1.0 or EPL-1.0 | Polygon contiguity for imported layers |
| [zip.js](https://gildas-lormeau.github.io/zip.js/) | BSD-3-Clause | `.rumb` project files, zipped imports and Shapefile exports |
| [sql.js](https://sql.js.org/) (SQLite compiled to WebAssembly) | MIT | Writing GeoPackage exports, loaded on first use |
| [FlatGeobuf](https://flatgeobuf.org/) (`flatgeobuf`, with FlatBuffers, slice-source and @repeaterjs/repeater, MIT and Apache-2.0) | BSD-3-Clause | Writing FlatGeobuf exports, loaded on first use |
| [Terra Draw](https://terradraw.io/) (`terra-draw` and `terra-draw-maplibre-gl-adapter`) | MIT | Drawing and editing features, loaded on first use |
| [geotiff.js](https://geotiffjs.github.io/) (`geotiff`, with pako, lerc, zstddec, @petamoriken/float16, quick-lru and xml-utils: MIT, Zlib, Apache-2.0, BSD-3-Clause and CC0-1.0) | MIT | Reading GeoTIFF and cloud-optimized GeoTIFF rasters, loaded on first use |
| [Proj4js](https://proj4js.org/) (`proj4`, with wkt-parser and mgrs) | MIT | Reprojecting rasters to the map, loaded on first use |
| [pdf-lib](https://pdf-lib.js.org/) (with @pdf-lib/standard-fonts, @pdf-lib/upng, pako and tslib: MIT, Zlib and 0BSD) | MIT | Writing print layouts as PDF, loaded on first use |
| [hyparquet](https://github.com/hyparam/hyparquet) | MIT | Reading attribute tables and tract values stored as Parquet |
| [GSAP](https://gsap.com/) and its ScrambleTextPlugin | [GSAP Standard "no charge" licence](https://gsap.com/standard-license) (not an open-source licence) | Animated readouts, loaded only when motion is allowed |
| [deck.gl](https://deck.gl/) (`@deck.gl/core`, `layers`, `aggregation-layers`, `maplibre`, with luma.gl, math.gl, loaders.gl, probe.gl and mjolnir.js) | MIT | Hexagon bins, 3D columns, heatmaps, arcs and links, loaded on first use |
| [PMTiles](https://github.com/protomaps/PMTiles) (`pmtiles`, with [fflate](https://github.com/101arrowz/fflate), MIT) | BSD-3-Clause | Reading the national tract tiles by range requests |
| [tippecanoe](https://github.com/felt/tippecanoe) 2.79.0, [@mapbox/vector-tile](https://github.com/mapbox/vector-tile-js) and [pbf](https://github.com/mapbox/pbf) | BSD-2-Clause, BSD-3-Clause | Building and checking the tract tiles (not shipped) |
| [ColorBrewer](https://colorbrewer2.org/) schemes (Cynthia Brewer, Mark Harrower and The Pennsylvania State University), values from RColorBrewer 1.1-3 | Apache-2.0 | Sequential, diverging and category palettes |
| [viridis](https://bids.github.io/colormap/) colormaps (Stéfan van der Walt and Nathaniel Smith), values from viridisLite 0.4.2 | CC0 | Viridis, Magma, Inferno, Plasma, Cividis, Mako and Rocket ramps |
| Okabe and Ito's color-blind-safe colors | Free to use | Category colors |
| JetBrains Mono, Antonio, Chakra Petch and Saira Stencil One, via [Fontsource](https://fontsource.org/) | SIL OFL 1.1 | Theme fonts |
| [esbuild](https://esbuild.github.io/), [Playwright](https://playwright.dev/) | MIT, Apache-2.0 | Building and testing (not shipped) |
| U.S. Census Bureau TIGER/Line, ACS and 2020 centers of population; CDC PLACES | Public data | Reference layer, tract tables and roads |
| [MARIS](https://maris.mississippi.edu/) layers | Public use; credit MARIS | Library layers (facilities, districts, Census tables) |
| [County Health Rankings & Roadmaps 2025](https://www.countyhealthrankings.org/) (University of Wisconsin Population Health Institute) | Free with citation | County health measures |
| [Natural Earth](https://www.naturalearthdata.com/) | Public domain | Backdrop |

The build writes each shipped component's version and licence, with the font
licence texts, to `dist/THIRD-PARTY.txt`.
