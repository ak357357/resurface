/** Short how-to in Tanglish (Tamil in English letters). */
const STEPS: [string, string][] = [
  ["1. Scan import", "Mesh → Import (STL / OBJ / PLY / 3MF). Size thappa irundha Mesh → Units-la inch / m select pannunga."],
  ["2. Clean pannunga", "Mesh → Auto Repair. Periya opening irundha ketkum: adhu nijamaana bore-na Cancel pannunga, open-a irukkum. Romba periya file-na Reduce."],
  ["3. Nera nikka vainga", "Align → Auto Align. Thappa ninna Ctrl+Z, appuram Object Align."],
  ["4. Size theriyanum-na", "Reference → Holes: hole Ø, depth, position table (Excel CSV). Analyze → Measure: rendu point naduvula alavu."],
  ["5. Sketch + dimension", "Sketch → 2D Sketch: cut panna odane line / circle varum. Dimension tool-la line-a click panni, veliya click pannunga."],
  ["6. 3D model", "Machined part: Model → Auto Tree. Illana Extrude / Revolve / Fillet Wizard: face-a click pannunga. Curved part: Freeform → Autosurface. Auto Tree warning-a kandippa padinga: 'check' nu body peru-la vandha tree thappu irukku. Side-la potta hole, countersink, first/last face-la 45° chamfer model aagum; fillet model aagadhu, neenga fillet tool-la podanum. Helical screw: core revolve + helix sweep flight automatic; taper core, 2 start, variable pitch, worm-na oru loft solid-a varum (1-2 nimisham aagum). Screw dimension report toast-la varum, clipboard-laiyum copy aagum."],
  ["7. Sariya irukka?", "Analyze → Deviation. Color mela click pannina andha idathoda error theriyum. 'Beyond max distance' 0 illana romba dhooramaana point irukku. 'Find extra / missing material' idhu ekkachakka mm³-oda sollum. Analyze → Wall Thickness: thin wall-a red-la kaattum. Analyze → Measure → References: rendu plane / axis select panna parallelism, perpendicularity, coaxiality varum. Ellathukkum 'Copy report' button irukku."],
  ["8. Veliya edunga", "Export → STEP (SolidWorks), DXF, Drawing DXF (dimension-oda). Visible-a irukkuradhu mattum pogum."],
];

export function HelpDialog({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal help" onClick={(e) => e.stopPropagation()}>
        <h2>Epdi use panradhu</h2>
        <div className="modal-body">
          {STEPS.map(([title, text]) => (
            <p key={title}>
              <b>{title}</b>
              <br />
              {text}
            </p>
          ))}
          <p>Mouse: right drag = thiruppa, middle drag = nagartha, wheel = zoom, F = full view, V = view cube (face / edge / corner click panna andha view).</p>
        </div>
        <div className="modal-actions">
          <button className="btn primary" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
