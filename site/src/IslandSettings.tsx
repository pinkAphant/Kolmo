import { useMemo, useState } from "react";
import {
  planWorldRules,
  WorldRecipeSchema,
  createWorldEdits,
  type WorldRecipe,
  type WorldChanges,
} from "../../src/world.ts";
import "./islandSettings.css";

const initial = WorldRecipeSchema.parse({ seed: 11 });

export default function IslandSettings({ close }: { close: () => void }) {
  const [recipe, set] = useState(initial);
  const [crew, setCrew] = useState("");
  const [changes, load] = useState<WorldChanges>();
  const [error, report] = useState("");
  const plan = useMemo(() => planWorldRules(recipe), [recipe]);
  const update = (patch: Partial<WorldRecipe>) => {
    set({ ...recipe, ...patch });
    load(undefined);
    report("");
  };
  const query = encodeURIComponent(JSON.stringify(recipe));
  const play = "/?play=dust&world=" + query + (crew ? "&room=" + plan.key + "-" + crew : "");
  const url = "data:application/json;charset=utf-8," + query;
  async function open(file: File) {
    try {
      const data = JSON.parse(await file.text());
      if ("world" in data) {
        if (!Array.isArray(data.removed)) throw new Error("Expected saved world edits");
        load(createWorldEdits(plan.key, data).snapshot());
        report("");
      } else {
        const parsed = WorldRecipeSchema.parse(data);
        if (parsed.layout !== "coastal") throw new Error("Select a coastal recipe for Dust.");
        update(parsed);
      }
    } catch (e) {
      report(e instanceof Error ? e.message : "Invalid file");
    }
  }
  return (
    <div className="island-settings">
      <aside>
        <button type="button" onClick={close}>← Launcher</button>
        <h1>Island settings</h1>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            const raw = String(data.get("seed"));
            const seed = raw === String(recipe.seed) ? recipe.seed : /^(0|[1-9][0-9]*)$/.test(raw) ? Number(raw) : raw;
            const parsed = WorldRecipeSchema.safeParse({ ...recipe, seed });
            if (parsed.success) update(parsed.data);
            else report("Use a seed between 0 and 4294967295.");
          }}
        >
          <label>World seed</label>
          <div>
            <input
              key={String(recipe.seed)}
              name="seed"
              aria-label="Seed"
              type="text"
              required
              maxLength={128}
              defaultValue={recipe.seed}
            />
            <button>Apply</button>
            <button type="button" onClick={() => update({ seed: crypto.getRandomValues(new Uint32Array(1))[0] })}>
              Roll
            </button>
          </div>
        </form>
        {(["islandDiameterM", "channelM", "coastWidthM"] as const).map((field, i) => (
          <label key={field}>
            {["Island diameter", "Open water", "Coastal slope width"][i]} <output>{recipe[field]} m</output>
            <input
              type="range"
              min={[1500, 192, 6][i]}
              max={[4500, 4500, 96][i]}
              step="1"
              value={recipe[field]}
              onChange={(e) => update({ [field]: e.target.valueAsNumber })}
            />
          </label>
        ))}
        <label>
          Bridge and highway direction
          <select value={recipe.coastAxis} onChange={(e) => update({ coastAxis: e.target.value as "x" | "z" })}>
            <option value="x">+X</option>
            <option value="z">+Z</option>
          </select>
        </label>
        <label>
          District mix
          <select
            value={recipe.zoning.join(",")}
            onChange={(e) => update({ zoning: WorldRecipeSchema.shape.zoning.parse(e.target.value.split(",")) })}
          >
            {![
              initial.zoning.join(","),
              "wild,wild,village,town",
              "suburb,city_small,city_medium,city_large",
              "wild",
            ].includes(recipe.zoning.join(",")) && <option value={recipe.zoning.join(",")}>Custom mix</option>}
            <option value={initial.zoning.join(",")}>Mixed coast</option>
            <option value="wild,wild,village,town">Rural</option>
            <option value="suburb,city_small,city_medium,city_large">Metropolitan</option>
            <option value="wild">Unsettled</option>
          </select>
        </label>
        <label>
          Crew name · up to 8 players
          <input
            placeholder="Leave blank for solo"
            maxLength={32}
            value={crew}
            onChange={(e) => setCrew(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))}
          />
        </label>
        <a
          className="play"
          href={play + (changes ? "&restore=" + plan.key : "")}
          onClick={() => {
            if (changes) sessionStorage.setItem(plan.key, JSON.stringify(changes));
          }}
        >
          Play world →
        </a>
        <a download={plan.key + ".recipe.json"} href={url}>
          Save recipe ↓
        </a>
        <label>
          Load recipe or matching edits
          <input
            type="file"
            accept=".json"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void open(f);
              e.target.value = "";
            }}
          />
        </label>
        {changes && (
          <p>
            {changes.removed.length} pieces removed · {changes.terrain?.length} terrain strokes. Changing the recipe
            clears loaded edits.
          </p>
        )}
        {error && <p role="alert">{error}</p>}
      </aside>
    </div>
  );
}
