import assert from "node:assert/strict";
import { test } from "node:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { SITE_MODES, type TemplateId } from "../site/src/modeState.ts";
import { KolmoTitleOverlay, getModeMechanism } from "../site/src/KolmoTitleOverlay.tsx";
import { KolmoModeHeader } from "../site/src/KolmoModeHeader.tsx";
import { playPanelClack } from "../site/src/menuClack.ts";

function escapeHtmlText(text: string): string {
  return text.replace(/&/g, "&amp;");
}

function renderOverlayForMode(activeView: TemplateId, isPauseMenu = false): string {
  return renderToStaticMarkup(
    React.createElement(KolmoTitleOverlay, {
      open: true,
      isPauseMenu,
      activeView,
      onSelectView: () => {},
      onStart: () => {},
      onOpenStudio: () => {},
    }),
  );
}

test("Rust left-rail launcher keeps identical DOM slot counts and pre-stacked text grids across all 6 modes (zero text-reflow shift)", () => {
  const renderedByMode = SITE_MODES.map((m) => ({
    id: m.id,
    supportsToolgun: m.supportsToolgun,
    html: renderOverlayForMode(m.id, false),
  }));

  const buttonCount0 = (renderedByMode[0]!.html.match(/<button\b/g) ?? []).length;
  assert.equal(
    buttonCount0,
    9,
    "expected 6 Rust-rail world plates + 3 permanent interlocked action doors/panels (Play + Studio + .glb Gate)",
  );

  for (const entry of renderedByMode) {
    const btnCount = (entry.html.match(/<button\b/g) ?? []).length;
    assert.equal(
      btnCount,
      buttonCount0,
      `mode "${entry.id}" changed button count (${btnCount} !== ${buttonCount0}), which causes button-row reflow`,
    );

    // Every tagline, primary CTA label, and controls hint from ALL 6 modes must remain mounted in single-cell grid stacks
    for (const modeMeta of SITE_MODES) {
      assert.ok(
        entry.html.includes(escapeHtmlText(`${modeMeta.tagline}.`)),
        `mode "${entry.id}" must keep "${modeMeta.id}" tagline in CSS grid stack to guarantee 0.000px vertical text shift`,
      );
      assert.ok(
        entry.html.includes(escapeHtmlText(modeMeta.primaryCta)),
        `mode "${entry.id}" must keep "${modeMeta.id}" primary CTA string in CSS grid stack to guarantee 0.000px horizontal button shift`,
      );
      assert.ok(
        entry.html.includes(escapeHtmlText(modeMeta.controlsHint)),
        `mode "${entry.id}" must keep "${modeMeta.id}" controls hint in CSS grid stack`,
      );
    }

    // Exactly 1 radio checked with roving tabIndex=0
    const checkedMatches = entry.html.match(/aria-checked="true"/g) ?? [];
    assert.equal(checkedMatches.length, 1, `mode "${entry.id}" must mark exactly one radio checked`);
    const tabZeroRadios = entry.html.match(/role="radio"[^>]*tabindex="0"/g) ?? [];
    assert.equal(tabZeroRadios.length, 1, `mode "${entry.id}" must expose roving tabindex="0" on selected radio`);

    // Primary start button always carries data-start="true" for visual & touch harnesses
    assert.ok(entry.html.includes('data-start="true"'), `mode "${entry.id}" must preserve button[data-start="true"]`);
  }
});

test("world rail classifies hinged doors and breakaway hull panels deterministically and header preserves fixed utility slots", () => {
  const doors = SITE_MODES.filter((m) => getModeMechanism(m.id) === "door");
  const panels = SITE_MODES.filter((m) => getModeMechanism(m.id) === "panel");
  assert.equal(doors.length, 3, "expected 3 hinged doors on the world rail");
  assert.equal(panels.length, 3, "expected 3 breakaway hull panels on the world rail");

  const roadHeader = renderToStaticMarkup(
    React.createElement(KolmoModeHeader, {
      activeView: "road",
      onSelectView: () => {},
      onOpenMenu: () => {},
      onOpenStudio: () => {},
    }),
  );
  const marinaHeader = renderToStaticMarkup(
    React.createElement(KolmoModeHeader, {
      activeView: "tugline",
      onSelectView: () => {},
      onOpenMenu: () => {},
      onOpenStudio: () => {},
    }),
  );

  assert.equal(
    (roadHeader.match(/<button\b/g) ?? []).length,
    (marinaHeader.match(/<button\b/g) ?? []).length,
    "KolmoModeHeader must keep constant button slots across Toolgun and fixed-rig modes so centered pill never shifts",
  );

  // Verify WebAudio synth degrades cleanly to a no-op in headless Node SSR
  assert.doesNotThrow(() => {
    playPanelClack("tick", 0);
    playPanelClack("clack", 2);
    playPanelClack("door", 0);
    playPanelClack("bust", 4);
  });
});
