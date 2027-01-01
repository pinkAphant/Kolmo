import { useRef, useState } from "react";
import { LayoutGrid, X } from "lucide-react";
import drawings from "./drawingIndex.json";

const positions = new Map(drawings.map((d,i) => [d.key, i]));
const domains = [...new Set(drawings.map(d => d.domain))];
const words = (s: string) => s.toLowerCase().replace(/[_/-]+/g, " ").trim().split(/\s+/);
function matches(term: string, candidate: string) {
  if (candidate.includes(term)) return true;
  if (term.length < 4) return false;
  // Accept a doubled key, a missing character or adjacent keys in reverse order.
  for (let i = 0; i < term.length; i++) {
    const rest = term.slice(0, i) + term.slice(i + 1);
    if (rest === candidate || term === candidate.slice(0, i) + candidate.slice(i + 1)) return true;
    if (i + 1 < term.length && candidate.includes(term.slice(0, i) + term[i+1] + term[i] + term.slice(i+2))) return true;
  }
  return false;
}

export function DrawingBrowser({onPick}: {onPick: (key: string) => void}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [domain, setDomain] = useState("");
  const list = drawings.filter(d => (!domain || d.domain === domain) &&
    words(query).every(q => words(d.key + " " + d.domain).some(w => matches(q, w))));
  function choose(key: string) {
    dialog.current?.close();
    onPick(key);
  }
  return <>
    <button type="button" onClick={() => {dialog.current?.showModal(); input.current?.focus();}}>
      <LayoutGrid /> Browse
    </button>
    <dialog className="drawing-browser" ref={dialog} aria-label="Drawing library">
      <div className="cad-row">
        <input ref={input} type="text" value={query} placeholder="Find a drawing…" aria-label="Find a drawing"
          onChange={e => setQuery(e.target.value)}
          onKeyDown={e => {if (e.key === "Enter" && list.length === 1) choose(list[0]!.key);}} />
        <select aria-label="Domain" value={domain} onChange={e => setDomain(e.target.value)}>
          <option value="">All domains</option>
          {domains.map(d => <option key={d} value={d}>{d === "cad" ? "CAD presets" : d}</option>)}
        </select>
        <span role="status">{list.length} of {drawings.length}</span>
        <button type="button" aria-label="Close library" onClick={() => dialog.current?.close()}><X /></button>
      </div>
      {!list.length && <p>Try a shorter name or choose All domains.</p>}
      <div className="drawing-grid" key={domain+query}>
        {list.map(d => <button key={d.key} type="button" title={d.key} onClick={() => choose(d.key)}>
          <span aria-hidden="true" style={{display:"block",width:"100%",aspectRatio:"1",backgroundImage:"url(/drawings.webp)",backgroundSize:"1600% 1500%",backgroundPosition:`${positions.get(d.key)!%16*100/15}% ${Math.floor(positions.get(d.key)!/16)*100/14}%`}}/>
          <strong>{d.key.split("/").pop()!.replace(/[_-]/g, " ")}</strong>
          <small>{d.domain} · {d.colliders} colliders</small>
        </button>)}
      </div>
    </dialog>
  </>;
}
