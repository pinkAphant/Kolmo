# Dust

Drive a buoyant truck around a seeded island, visit four C12 villages or cross the bridge to the mainland. The highway streams in both directions. Six salvage objects sit near the ring and the shore. The default seed is 11.

Run `npm run dev` from the template. In the Kolmo site, **World Studio** previews recipes, saves them as JSON and launches this same template. For standalone projects pass a recipe to `<App recipe={{ seed: 42, islandDiameterM: 3000 }} />`.

| Control | Action |
| --- | --- |
| WASD or arrows | Move or drive |
| Shift / Space | Sprint or boost / jump or brake |
| E or F | Board or exit |
| R | Return the truck to the bridge junction |
| V | Switch first and third person |
| 1 / 2 / 0 | Equip Toolgun / selected armory item / holster |
| Tab | Open Studio. Choose an armory item in Catalog or select Terrain in Tools. |
| Click / Shift-click in Terrain mode | Dig / raise |
| L / N | Toggle headlights / cycle sky |

In first person, use the selected launcher to remove generated building pieces, trunks and bridge spans. The game uses the existing camera hit query. The two launcher models share that interaction.

The site worker supports crews of up to eight. World Studio generates the room link. Standalone multiplayer requires a configured room host. Crews share avatar positions, generated-object removals and additive terrain strokes. Truck physics and the salvage counter run locally.
