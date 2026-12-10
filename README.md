<h1 align="center">Resurface</h1>

<p align="center">
  <b>Scan-to-CAD reverse engineering.</b><br>
  Turn STL files and 3D scans into editable CAD solids and export STEP / IGES.
</p>

<p align="center">
  <a href="https://github.com/clucraft/resurface/releases/latest"><b>Download for Windows</b></a> ·
  <a href="#auto-convert-stl-to-step-in-one-click">Auto Convert</a> ·
  <a href="#reverse-engineering-a-3d-scan">Scan workflow</a> ·
  <a href="#mechanical-reverse-engineering-tools">Mechanical tools</a> ·
  <a href="#all-features">All features</a> ·
  <a href="#development">Development</a>
</p>

![Auto Convert: the imported STL with its triangles on the left of the divider, the rebuilt CAD solid on the right, coloured by face type](docs/screenshots/auto-convert.png)

Resurface runs as a Windows desktop app (Electron) and in any modern Chromium browser. The
geometry kernel is Open CASCADE 8 compiled to WebAssembly; rendering uses three.js. Everything runs
locally, and nothing is uploaded.

> Status: 0.1, with the core workflow complete. Under active development.

## Auto Convert: STL to STEP in one click

Do you have an STL of a part whose CAD file is lost? It might be a Thingiverse download, an old
export or a supplier's part. Import it and click **Model → Auto Convert**. Resurface rebuilds it
as a real CAD solid, ready for Fusion, SolidWorks, FreeCAD, Onshape or any CAM package.

- **Real faces, not a triangle soup in a STEP file.** Planes, cylinders, cones, spheres and tori
  (fillets) are recognised and built as exact analytic faces, with true edges where they meet.
- **Always a closed solid.** Areas that match no surface type stay as faceted faces, so the solid
  still closes. The result panel reports the recognised area, the faceted triangles left, the
  largest deviation from the STL and the volume.
- **See what you got.** The *conversion map* colours every face by type: grey planes, blue
  cylinders, teal cones, purple spheres, yellow tori and red facets. The *Compare* divider slides
  between the original STL and the CAD result from the same camera.
- **Keep going or export.** *Create body* adds the solid to the model. Export it as **STEP** or
  IGES, or keep modelling on it in Resurface with fillets, booleans or mirror.
- **Fast and local.** Typical parts convert in seconds and detailed ones in under a minute. The
  fit tolerance follows the model size; raise it for noisy scans.

| The STL as imported: 8,892 triangles | After Auto Convert: 25 exact faces, a valid solid |
| --- | --- |
| ![The housing STL shown with its triangle edges](docs/screenshots/auto-convert-stl.png) | ![The converted housing coloured by face type: planes, cylinders, countersink cones, a spherical dome and a fillet torus](docs/screenshots/auto-convert-cad.png) |

The housing above was modelled with 6 planes, 12 cylinders, 5 cones, 1 sphere and 1 torus. Auto
Convert recovers exactly those 25 faces from the STL in about half a second.

![The converted body in the model tree with its face breakdown, on the Export tab with STEP and IGES](docs/screenshots/auto-convert-export.png)

**Try it:** *File → Samples → Mounting plate (CAD STL)*, then *Model → Auto Convert*.

Auto Convert works best on STLs that came from CAD, such as machined, turned and printed parts.
Organic shapes like handles, figures and body panels have no planes or cylinders to find. Use
*Freeform → Autosurface* for those.

## Reverse engineering a 3D scan

For real scans, Resurface has a complete reverse-engineering toolset: fit primitives, align the
scan, sketch on sections, build parametric features, surface organic shapes and check the result
against the scan.

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/smart-select-fit.png" alt="Smart select on a scanned bracket with fitted plane and cylinder primitives"><br>
      <b>Smart select and fit primitives.</b> One click selects a whole plane, cylinder, cone or
      sphere face and stops at fillets. Fit it as reference geometry, with RMS and max deviation shown.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/object-align.png" alt="Object Align straightening a tilted grille scan from two fitted planes"><br>
      <b>Align.</b> Straighten a tilted scan onto the world axes from fitted primitives. N-point
      registration and ICP fine alignment line up two scans.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/sketch-auto-fit.png" alt="Section sketch of a turned shaft with lines and arcs auto-fitted to the section"><br>
      <b>Sketch on sections.</b> Cut the scan with a plane and <i>Auto fit</i> the section into
      tangent lines and arcs. Add constraints and driving dimensions with a live solver.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/revolve.png" alt="Revolve preview of the fitted shaft profile"><br>
      <b>Parametric features.</b> Extrude, revolve, loft, booleans, fillet, chamfer and mirror.
      Edit a sketch or a dimension and the dependent bodies rebuild.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshots/autosurface.png" alt="Autosurface patch layout on an organic handle scan"><br>
      <b>Freeform surfacing.</b> <i>Autosurface</i> lays out a watertight NURBS patch network on
      organic shapes in one click. <i>Fit Surface</i> and <i>Quad Surface</i> give manual control.
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshots/deviation.png" alt="Deviation colour map between the shaft scan and the revolved CAD body"><br>
      <b>Deviation analysis.</b> A colour map of the scan against the CAD model, with a tolerance
      band, RMS and the share of points in tolerance.
    </td>
  </tr>
</table>

### Typical workflow

**STL from CAD** (for example a Thingiverse part whose source file is lost):

1. Import the STL.
2. Click *Model → Auto Convert*.
3. Check the conversion map and the Compare divider.
4. Click *Create body*.
5. Export with *Export → STEP*.

**3D scan:**

1. **Import** a scan and clean it up on the *Mesh* tab: Clean, Fill Holes, Reduce.
2. **Smart-select** faces (key `5`) and fit planes or cylinders on the *Reference* tab.
3. **Align** the scan to the world axes with *Align → Object Align*: base plane → Z, side plane → X.
4. **Sketch** on a section (*Sketch → 2D Sketch*). Click section curves with **Auto fit**, add
   constraints and dimensions, then **Extrude** or **Revolve** on the *Model* tab.
5. For organic areas use **Fit Surface**, **Quad Surface** or **Autosurface** on the *Freeform* tab.
6. Check **Deviation** on the *Analyze* tab and **Export** STEP or IGES.

Built-in samples (*File → Samples*):

- a mechanical bracket;
- a turned shaft;
- an organic handle;
- a bumper grille;
- a mounting plate STL exported from CAD, for trying Auto Convert.

## Mechanical reverse engineering tools

> These tools are on the `solidworks-features` branch. The Windows installer linked above does
> not include them: run from source (see [Development](#development)).

### Feature wizards

*Model → Wizards* builds one feature at a time from triangles you select, so you control the tree.

| Wizard | Select | You get |
| --- | --- | --- |
| Extrude | one flat face (top of a boss, floor of a pocket) | boss or cut extrude with outline, height and draft |
| Revolve | the round surface of a journal, boss or bore | boss or cut revolve about the fitted axis |
| Fillet | only the rounded surface | measured radius, applied to the matching sharp edge |

Choose the body to merge with or cut from, and how far to round sizes (off, 0.1, 0.5 or 1 mm).
On the built-in bracket sample the four steps base, boss, bore and fillet came out at the design
sizes (12, 16, D30, D15, R2.5). On the crankshaft scan the Revolve wizard read the main journals as
D79.4 to D79.5 and the crank pins as D63.5. Rounded or cast faces can give a short height: check the
preview and edit the feature afterwards. The first click on a large scan takes 10 to 20 s.

### Auto Align

*Align → Auto Align* puts the largest flat face on Z = 0, runs the side walls along X / Y and puts
the origin on the bore or shaft axis (or the middle). Round parts have no fixed rotation about Z,
and cast parts without a clear face can sit a fraction of a degree off: check the view, and use
*Object Align* when a particular face must be the datum. Ctrl+Z undoes it.

### Autosave

Unsaved work is copied inside the app a few seconds after each change, closing with unsaved changes
asks first, and the next start offers to restore. The copy is a safety net, not a project file.

### Sections to sketch and DXF

*Sketch → 2D Sketch* and *Sketch → Sections* convert each cut into lines, arcs and circles
(*Auto sketch*; the tolerance starts at 0.1 mm, or about five times the scan noise on a rough scan,
up to 0.5 mm). Round holes become single circles with a diameter
dimension; radius dimensions on arcs are optional. *Export → DXF* writes the visible sketches in
millimetres, each in its own plane's X/Y with one layer per sketch. STEP and IGES carry the same
curves in 3D. The plain DXF has no dimensions.

*Export → Drawing DXF* adds a `DIM` and a `CENTER` layer: overall width and height, the diameter of
every circle (also a bore cut by a slot or keyway), hole positions from a central bore or else the
lower-left corner (up to 12 holes), radii of arcs that
have a radius dimension in the sketch, and centre lines. Several sketches are placed side by side.
Sizes are the measured ones; use *Round sizes* in the sketch first for nominal values.

### A3 drawing

*Export → A3 Drawing* draws the visible bodies as front, top and left views (first angle) on an A3
sheet with hidden lines, overall sizes, hole sizes and positions, `N x Ø` and `PCD Ø` for bolt
circles, and a title block. It is a DXF with the geometry at 1:1 (the sheet is scaled around it).
Make a body first (for example with Auto Tree). It is a starting drawing: tolerances, threads,
sections and material are for you to add.

### Small helpers

- **Units / scale** (*Mesh → Units*): fix a scan that came in inches or metres.
- **Hole table**: after *Detect holes*, with *Save CSV*. A Note column gives counterbores and
  countersinks.
- **Sketch dimensions**: pick a line, click empty space and type the length; click a label to edit.
- **Wall Thickness** (*Analyze*): colours the scan by wall thickness (a ray goes into the material from each point), with a minimum-wall check and the thinnest point. Sharp edges can read thinner than they are.
- **Volume errors** (in Deviation): *Find extra / missing material* lists the patches that stand more than the tolerance outside or inside the CAD, with estimated volumes (area × mean deviation).
- **GD&T** (*Measure → References*): pick two features for parallelism, perpendicularity and coaxiality; flatness and cylindricity are an upper bound from the fit residuals (2 × largest), not from a full point check.
- **Curvature comb** (in the section tool): spikes along the section curve; equal spikes mean a true arc. Every measurement panel has *Copy report*, and every entity can carry a *Note* (shown in the model tree tooltip).
- **Deviation**: click the scan to read the gap there, or *Show worst point*. All points count in the
  statistics; *Max distance* only turns far points grey, and their share is shown.
- Long scan calculations can be cancelled, and **Help** in the top bar lists the usual steps.

### Auto Tree

*Model → Auto Tree* turns a scan of a machined part into an editable, numbered feature tree.

1. It decides how the part was made: **revolve**, **extrude** or **mixed**.
2. Turned bodies become one revolve about a center axis. Other parts become level extrudes;
   where the cross-section changes with height, the level is split into thinner ones. Small fillets
   and drafts that hardly change the volume are left out (add them with a fillet afterwards).
3. Repeating teeth and equally spaced equal holes become one cut with a **circular pattern**.
4. Other holes, key slots and pockets are added as cuts. Each step gets its reference plane.
   Holes drilled across the extrude direction are cut as one **side hole** step, countersunk
   mouths as a cone cut, and a 45° chamfer along the first or last face as a last **Chamfer** step.
   Fillets are still left out.
5. Each extruded boss merges into the body as one feature; there are no separate combine steps.
6. A **feeder screw** (a shaft with one helical flight standing well proud of the core) becomes a
   revolve of the core plus one flight section swept along a helix: pitch and hand come from the
   helix fit, the flight section is measured from an axial cut, and the start and end of the
   flight from the teeth seen at all angles. When the kernel cannot fuse the flight with the core
   (a tapered core, say), or for worms and other grooved screws, the screw is built as **one loft
   through radial sections of the scan**: the part is cut at many heights, the outer radius is read
   at 200 to 360 angles in each, and the surface is built from B-spline patches that pass through
   those points (no boolean, so it also covers a second start and a pitch that changes along the
   screw). The angles follow the flight from section to section, also across gaps in the flight, and
   the axis is fitted from the outer circles. Outer diameters are made constant per zone and rounded
   to 0.5 or 0.1 mm. This needs a minute or two on a long screw. Auto Tree also writes a **screw
   dimension report** into the message (and copies it): length, hand, starts, lead, and the
   diameter of every zone. A bore, keyways and flats, and the ramp at the end of a flight are not
   modelled exactly; check with Deviation.

The result is listed under **Design steps** in the model tree. Auto Tree then compares the finished
body with the scan: if parts of the scan are far from it, or it fell into separate solids, you get an
error message and the last body is named `(check: ...)`. Otherwise the message gives the volume
difference. Check the shape with *Analyze → Deviation* either way: passing this check is not an
inspection, and small features can still be missing.

On a 2.2 million triangle scan of a cam gear (Artec 3D sample) it found a mixed part with 44
teeth and built a revolve, one patterned tooth cut, six holes and a key slot in about 36 s. 98%
of sampled scan points lay within 0.2 mm of the solid; the largest gap was about 1.1 mm.

Limits:

- Patterns are found for round holes (circular, linear, mirrored) and gear teeth only.
- Holes drilled from the side (across the main direction) are not modelled, and countersinks are not
  cut (the message counts them). Rounded keyway ends are cut square.
- Parts without clear flat faces, and organic shapes, are not supported.
- Some fillets near gear teeth are replaced by straight chords.
- Curved faces on extruded parts show as small steps. On a motorcycle triple clamp scan (Artec 3D
  sample) the tree had about 170 lines and took about 4 minutes; 80% of sampled scan points lay
  within 0.2 mm and 97% within 0.5 mm (largest gap about 1.2 mm). For the exact shape without
  editable features, use *Freeform → Autosurface* (patch density about 4000).
- Long shafts with faces stacked along their length (crankshafts) are built level by level. On a
  900 mm six-throw crankshaft scan (Artec 3D sample) the tree had about 260 lines and took about
  3.5 minutes; 61% of sampled scan points lay within 0.5 mm and 84% within 1 mm (largest gap about
  7 mm). Fillets, helical gear teeth and most oil holes are not modelled as features.
- Threads are not modelled; add them in your CAD program.
- It has been tried on four real scans; other test parts were generated from CAD.
- Assemblies and jointed parts are rebuilt as one solid about one axis. On a 630 mm CV axle
  scan (Artec 3D sample) the plain shaft matched within about 0.2 mm, but only about half of
  all scan points did; the joints, boots and flange recesses differ by several millimetres in places.

### Other tools

| Tool | Where | What it does |
| --- | --- | --- |
| **Detect Holes** | Reference | Hole diameters and depths, counterbore and countersink notes, metric thread sizes (CSV) and bolt circles (PCD). |
| **Auto Helix** | Reference | A helix curve (radius, pitch, turns, hand) from a scanned spring or thread. Select its surface first. |
| **Turned Profile** | Reference | The half profile of a shaft or bush about a selected axis, as a sketch ready to revolve. |
| **Convert** | Sketch editor | Projects a body edge into the sketch (SolidWorks *Convert Entities*). |
| **Round sizes** | Sketch editor | Rounds measured dimensions to practical values. |
| **Auto Repair** | Mesh | Welds cracks, removes degenerate triangles, fixes normals and closes holes. Asks before closing large openings. |

## All features

| Area | What you can do |
| --- | --- |
| **Auto Convert (STL → CAD)** | One click (*Model → Auto Convert*) rebuilds an STL exported from CAD as a solid of real faces: planes, cylinders, cones, spheres and tori (fillets), with exact edges between them, ready for STEP. Areas it cannot recognise stay as faceted faces, so the result is always a closed solid. The conversion map colours faces by type, and the **Compare** split view shows STL and CAD side by side. |
| **Import** | STL (ASCII/binary, streamed), OBJ, PLY (ASCII/binary, colours, point clouds) and PTX gridded scans. Drag and drop, or use *Mesh → Import*. Scans up to ~20M triangles stay interactive (LOD while orbiting, background spatial indexing). |
| **Mesh** | **Auto Repair** in one click. Reduce (quadric decimation, plus clustering for huge scans). Taubin smoothing (whole mesh or a selection). Fill holes with curvature-matched patches. Clean small shells and degenerates. Clip with a plane, delete, flip. **De-feature**: remove stamps and markers and fill smoothly. |
| **Selection** | Brush, rectangle and lasso (visible triangles only). **Smart select**: primitive-aware region growing that selects a whole plane, cylinder, cone or sphere face and stops at fillet boundaries. Grow, shrink, invert, connected. |
| **Reference geometry** | Fit a plane, cylinder, cone or sphere to the selection, or *auto-detect* the type (robust least squares + RANSAC). A center axis is added automatically to a fitted cylinder or cone. Reference lines: axes, plane intersections, 2 points. Points: picked, centres, 3-plane intersections. Constructed planes: offset, mid-plane, 3 points, through an axis, and more. **Symmetry plane** finder with a mirror-deviation colour map and fine-tuning. |
| **Alignment** | **Object Align** to the world coordinate system from primitives, numeric move and rotate, **N-point** registration of two scans, **fine align** (point-to-plane ICP). |
| **2D sketching** | Interactive sections: world or reference planes, perpendicular to or through an axis, parallel stacks. Sketch over the section points with lines, 3-point arcs, circles, rectangles and splines. **Fit line/arc/circle** to section points, or **auto-fit** whole section curves into tangent lines and arcs. Geometric constraints (H, V, coincident, parallel, perpendicular, tangent, equal, concentric, collinear, midpoint, fix) and driving dimensions, solved in real time. Trim and fillet. The sketch origin is shown and can be snapped to. **Convert** body edges, and **round** measured sizes. |
| **3D sketching** | Draw smooth curves directly on the scan (a spline snapped to the surface). |
| **CAD features** | Extrude (one side, symmetric or two sides, with draft), revolve, loft through sections, surfaces from primitives, booleans (unite, subtract, intersect), fillet and chamfer with edge picking, mirror, **cut extrude** and **cut revolve**, **linear** and **circular pattern**, **helix**, **sweep**, **split** and **thicken**. All features stay parametric: edit a sketch or dimension and dependent bodies rebuild. |
| **Surfacing** | **Fit Surface**: a NURBS surface fitted to a selected region, with a live deviation map. **Quad Surface**: build a quad cage on the scan, or generate it from a selection; the Catmull–Clark limit surface snaps to the scan. **Autosurface**: one-click NURBS patch layout for organic shapes. It is G2 everywhere except G1 at extraordinary points, and gives a watertight solid when the shape is closed. |
| **Analysis** | Real-time **deviation** colour map (scan → CAD or CAD → scan) with a tolerance band and statistics. Curvature map. Measurements: points, planes, axes, angles. **Compare** split view (viewport toolbar): the scan with its triangle edges on the left of a draggable divider, the CAD model on the right, from the same camera. |
| **Export** | STEP (AP214, named bodies and visible reference planes, surfaces, axes, points and curves), DXF (2D sketches), IGES 5.3 (trimmed NURBS surfaces, including reference surfaces), and STL of CAD bodies or of the scan. Projects save as `.rsf`. |

### Navigation

| Input | Action |
| --- | --- |
| Right drag | Rotate around the point under the cursor |
| Middle drag (or Shift + right drag) | Pan |
| Wheel | Zoom at the cursor |
| `V` | View cube: click a face, edge or corner to look from there |
| `F` | Fit all |
| `1`–`5` | Pick / Brush / Rectangle / Lasso / Smart select |
| Shift / Ctrl + click | Add to / remove from the selection |
| `[` `]` | Brush size |
| `Esc` | Cancel the tool / leave the compare view / clear the selection |
| Ctrl+Z / Ctrl+Y | Undo / redo |

In the sketch editor: `L` line, `A` arc, `C` circle, `R` rectangle, `S` spline, `D` dimension,
`T` trim, `N` normal view, `Del` delete.

## Installing (Windows)

1. Download `Resurface-Setup-<version>.exe` from
   [Releases](https://github.com/clucraft/resurface/releases/latest).
2. Run it. It installs for the current user and needs no admin rights.

The installer isn't code-signed yet, so Windows SmartScreen may warn about it. Choose **More info →
Run anyway**.

You can open scan files (`.stl .obj .ply .ptx .3mf`) and projects (`.rsf`) with Resurface from
Explorer. To build the installer yourself, see [Development](#development).

## Development

Requires Node.js 22+ (developed on Node 24).

```bash
npm install
npm run dev          # browser dev server with hot reload → http://localhost:5173
npm run dev:stable   # no hot reload (stable session while files change) → http://localhost:5174
npm test             # unit tests (vitest, ~400 tests)
npm run typecheck
npm run desktop      # build and run the Electron desktop app
npm run dist:win     # build the Windows installer into release/
```

`RESURFACE_SMOKE=<dir> npx electron .` runs an automated smoke test of the desktop build. It loads
a sample, exercises the CAD kernel, and writes a screenshot and a JSON report.

The README screenshots are generated by a scripted tour. With `npm run dev:stable` running, run
this (in Git Bash or another POSIX shell):

```bash
RESURFACE_DEV_URL=http://localhost:5174 RESURFACE_TOUR_SIZE=1100x700 RESURFACE_TOUR_DIR=docs/screenshots RESURFACE_TOUR_SCRIPT=scripts/readme-tour.js npx electron .
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the module layout.

## Licences

Resurface's own code is private. Third-party components:

- Open CASCADE Technology (LGPL-2.1, via `replicad-opencascadejs`);
- three.js and three-mesh-bvh (MIT);
- React (MIT);
- lucide icons (ISC);
- Electron (MIT).

### Inspect Diameters (Analyze tab)

For turned and screw parts: cuts the scan along its fitted axis, fits circles and lists every diameter zone with roundness, straightness, length range and spread. Type the drawing size and tolerance for OK / NOT OK, click the part to pick a zone, and make a PDF inspection report. Accuracy is that of the scan; scanner accuracy and scale error are not included.
