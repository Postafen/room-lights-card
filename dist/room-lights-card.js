/*
 * Room Lights Card – en lista med rum där varje rad visar temperatur/fuktighet
 * och har en brytare som styr alla lampor i rummet.
 * https://github.com/Postafen/room-lights-card
 */
const RLC_VERSION = "1.2.0";

const UNAVAILABLE = ["unavailable", "unknown"];
const COLOR_MODES = ["hs", "rgb", "rgbw", "rgbww", "xy"];

const isGroup = (stateObj) =>
  !!stateObj && Array.isArray(stateObj.attributes?.entity_id);

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[c]);

const fireEvent = (node, type, detail) =>
  node.dispatchEvent(
    new CustomEvent(type, { detail, bubbles: true, composed: true })
  );

const modes = (st) => st?.attributes?.supported_color_modes || [];
const isDimmable = (st) => {
  const m = modes(st);
  return m.length ? !(m.length === 1 && m[0] === "onoff") : true;
};
const supportsColor = (st) => modes(st).some((m) => COLOR_MODES.includes(m));
const supportsTemp = (st) =>
  modes(st).includes("color_temp") || supportsColor(st);

const lightColor = (st) => {
  const rgb = st?.attributes?.rgb_color;
  return rgb
    ? `rgb(${rgb.join(",")})`
    : "var(--state-light-active-color, var(--amber-color, #ffc107))";
};

const brightnessPct = (st) => {
  if (!st || st.state !== "on") return 0;
  const b = st.attributes.brightness;
  return b == null ? 100 : Math.max(1, Math.round((b / 255) * 100));
};

/* ------------------------------------------------------------------ */
/* Hitta rum, lampor och sensorer                                      */
/* ------------------------------------------------------------------ */
function entityArea(hass, eid) {
  const ent = hass.entities?.[eid];
  if (!ent) return undefined;
  if (ent.area_id) return ent.area_id;
  const dev = ent.device_id && hass.devices?.[ent.device_id];
  return dev?.area_id || undefined;
}

function indexAreas(hass) {
  const byArea = {};
  for (const eid of Object.keys(hass.states)) {
    const domain = eid.split(".")[0];
    if (domain !== "light" && domain !== "sensor") continue;
    const reg = hass.entities?.[eid];
    if (reg && (reg.hidden || reg.entity_category)) continue;
    const area = entityArea(hass, eid);
    if (!area) continue;
    const a = (byArea[area] ||= { lights: [], temp: [], hum: [] });
    if (domain === "light") a.lights.push(eid);
    else {
      const attrs = hass.states[eid].attributes || {};
      const dc = attrs.device_class;
      const unit = attrs.unit_of_measurement;
      if (dc === "temperature" || (!dc && ["°C", "°F"].includes(unit)))
        a.temp.push(eid);
      else if (dc === "humidity") a.hum.push(eid);
    }
  }
  return byArea;
}

function areasWithLights(hass, exclude = []) {
  const byArea = indexAreas(hass);
  return Object.values(hass.areas || {})
    .filter(
      (a) =>
        byArea[a.area_id]?.lights.length &&
        !exclude.includes(a.area_id) &&
        !exclude.includes(a.name)
    )
    .sort((a, b) => a.name.localeCompare(b.name, hass.locale?.language));
}

// Första sensorn som har ett värde, annars den första i listan
function firstAvailable(hass, list) {
  return (
    list.find((e) => {
      const st = hass.states[e];
      return st && !UNAVAILABLE.includes(st.state) && !isNaN(parseFloat(st.state));
    }) || list[0]
  );
}

function detectArea(hass, areaId) {
  const info = indexAreas(hass)[areaId] || { lights: [], temp: [], hum: [] };
  const areaReg = hass.areas?.[areaId];
  const okState = (e) => e && hass.states[e];
  const group = info.lights.find((l) => isGroup(hass.states[l]));
  return {
    lights: info.lights.filter((l) => !isGroup(hass.states[l])),
    entity: group,
    temperature: okState(areaReg?.temperature_entity_id)
      ? areaReg.temperature_entity_id
      : firstAvailable(hass, info.temp),
    humidity: okState(areaReg?.humidity_entity_id)
      ? areaReg.humidity_entity_id
      : firstAvailable(hass, info.hum),
  };
}

function resolveRooms(hass, cfg) {
  const byArea = indexAreas(hass);
  const empty = { lights: [], temp: [], hum: [] };

  let roomCfgs = cfg.rooms;
  if (!roomCfgs || !roomCfgs.length) {
    roomCfgs = areasWithLights(hass, cfg.exclude_areas || []).map((a) => ({
      area: a.area_id,
    }));
  }

  return roomCfgs.map((raw) => {
    const rc = typeof raw === "string" ? { area: raw } : raw || {};
    const areaReg = rc.area ? hass.areas?.[rc.area] : undefined;
    const info = rc.area ? byArea[rc.area] || empty : empty;

    const lights =
      rc.lights && [].concat(rc.lights).length
        ? [].concat(rc.lights)
        : rc.entity && !rc.area
        ? [rc.entity]
        : info.lights.slice();

    const groups = lights.filter((l) => isGroup(hass.states[l]));
    const entity =
      rc.entity || (lights.length === 1 ? lights[0] : groups[0] || lights[0]);

    // Alla faktiska lampor (grupper expanderas)
    const all = new Set();
    const add = (l, depth = 0) => {
      const st = hass.states[l];
      if (isGroup(st) && depth < 5)
        st.attributes.entity_id.forEach((m) => add(m, depth + 1));
      else if (l && l.startsWith("light.")) all.add(l);
    };
    lights.forEach((l) => add(l));
    if (entity && !rc.lights?.length) add(entity);

    const pick = (explicit, areaField, list) => {
      if (explicit === false) return undefined;
      if (explicit) return explicit;
      if (areaReg?.[areaField] && hass.states[areaReg[areaField]])
        return areaReg[areaField];
      return firstAvailable(hass, list);
    };

    return {
      name:
        rc.name ||
        areaReg?.name ||
        hass.states[entity]?.attributes?.friendly_name ||
        rc.area ||
        entity ||
        "?",
      icon:
        rc.icon ||
        (cfg.use_area_icon && areaReg?.icon) ||
        "mdi:lightbulb",
      entity,
      entityIsGroup: isGroup(hass.states[entity]),
      lights: [...all],
      temperature: pick(rc.temperature, "temperature_entity_id", info.temp),
      humidity: pick(rc.humidity, "humidity_entity_id", info.hum),
    };
  });
}

/* ------------------------------------------------------------------ */
/* Reglage (slider) med pekare och tangentbord                         */
/* ------------------------------------------------------------------ */
function attachSlider(el, vertical, getValue, onMove, onCommit) {
  let active = false;
  el.tabIndex = 0;
  el.setAttribute("role", "slider");
  el.setAttribute("aria-valuemin", "0");
  el.setAttribute("aria-valuemax", "100");
  const pct = (ev) => {
    const r = el.getBoundingClientRect();
    const p = vertical
      ? 1 - (ev.clientY - r.top) / r.height
      : (ev.clientX - r.left) / r.width;
    return Math.round(Math.min(1, Math.max(0, p)) * 100);
  };
  el.addEventListener("pointerdown", (ev) => {
    ev.stopPropagation();
    active = true;
    el.dataset.dragging = "1";
    el.setPointerCapture?.(ev.pointerId);
    onMove(pct(ev));
  });
  el.addEventListener("pointermove", (ev) => {
    if (active) onMove(pct(ev));
  });
  el.addEventListener("pointerup", (ev) => {
    if (!active) return;
    active = false;
    delete el.dataset.dragging;
    onCommit(pct(ev));
  });
  el.addEventListener("pointercancel", () => {
    active = false;
    delete el.dataset.dragging;
  });
  el.addEventListener("click", (ev) => ev.stopPropagation());
  el.addEventListener("keydown", (ev) => {
    const step = { ArrowUp: 5, ArrowRight: 5, ArrowDown: -5, ArrowLeft: -5 }[
      ev.key
    ];
    if (!step) return;
    ev.preventDefault();
    const v = Math.min(100, Math.max(0, getValue() + step));
    onMove(v);
    onCommit(v);
  });
}

/* ------------------------------------------------------------------ */
/* Kortet                                                              */
/* ------------------------------------------------------------------ */
class RoomLightsCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._vmSig = null;
  }

  static getStubConfig() {
    return { title: "Rum" };
  }

  static getConfigElement() {
    return document.createElement("room-lights-card-editor");
  }

  setConfig(config) {
    if (!config) throw new Error("Ogiltig konfiguration");
    if (config.rooms !== undefined && !Array.isArray(config.rooms)) {
      throw new Error("'rooms' måste vara en lista");
    }
    this._config = {
      show_header_toggle: true,
      detail_view: "auto",
      exclude_areas: [],
      ...config,
    };
    this._vmSig = null;
    if (this._hass) this._update();
  }

  set hass(hass) {
    this._hass = hass;
    this._ensureSwitchLoaded();
    this._update();
    if (this._dialog) this._dialog.update();
  }

  disconnectedCallback() {
    if (this._dialog) this._dialog.close();
  }

  getCardSize() {
    return 1 + (this._rooms ? this._rooms.length : 3);
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6 };
  }

  async _ensureSwitchLoaded() {
    if (customElements.get("ha-switch") || RoomLightsCard._switchLoading) return;
    RoomLightsCard._switchLoading = true;
    try {
      const helpers = await window.loadCardHelpers?.();
      const light = Object.keys(this._hass.states).find((e) =>
        e.startsWith("light.")
      );
      if (helpers && light) {
        const card = await helpers.createCardElement({
          type: "entities",
          entities: [light],
        });
        card.hass = this._hass;
      }
    } catch (e) {
      /* ignoreras */
    }
  }

  _fmt(eid) {
    const st = eid && this._hass.states[eid];
    if (!st || UNAVAILABLE.includes(st.state)) return null;
    if (this._hass.formatEntityState) return this._hass.formatEntityState(st);
    const unit = st.attributes.unit_of_measurement;
    return unit ? `${st.state} ${unit}` : st.state;
  }

  _buildViewModel() {
    const hass = this._hass;
    this._rooms = resolveRooms(hass, this._config);
    return this._rooms.map((r) => {
      const states = r.lights.map((l) => hass.states[l]).filter(Boolean);
      const available = states.filter((s) => !UNAVAILABLE.includes(s.state));
      const onLights = available.filter((s) => s.state === "on");
      const on = onLights.length > 0;
      const parts = [this._fmt(r.temperature), this._fmt(r.humidity)].filter(
        Boolean
      );
      if (this._config.show_lights_count && states.length > 1) {
        parts.push(`${onLights.length}/${states.length} på`);
      }
      if (!available.length) parts.push("Ej tillgänglig");
      return {
        name: r.name,
        icon: r.icon,
        on,
        color: on
          ? lightColor(onLights.find((s) => s.attributes.rgb_color) || onLights[0])
          : null,
        disabled: !available.length,
        secondary: parts.join(" · "),
      };
    });
  }

  _update() {
    if (!this._hass || !this._config) return;
    const vm = this._buildViewModel();
    const sig = JSON.stringify(vm);
    if (sig === this._vmSig) return;
    this._vmSig = sig;
    this._render(vm);
  }

  _render(vm) {
    const cfg = this._config;
    const anyOn = vm.some((r) => r.on);
    const allDisabled = vm.every((r) => r.disabled);

    const header =
      cfg.title || (cfg.show_header_toggle && vm.length > 1)
        ? `<div class="header">
            <div class="title">${esc(cfg.title || "")}</div>
            ${
              cfg.show_header_toggle && vm.length > 1
                ? `<div class="switch" data-all="1"><ha-switch></ha-switch></div>`
                : ""
            }
          </div>`
        : "";

    const rows = vm
      .map(
        (r, i) => `
        <div class="row ${r.on ? "on" : ""}" data-idx="${i}" role="button" tabindex="0"
             style="${r.color ? `--rlc-color:${r.color}` : ""}">
          <div class="icon"><ha-icon icon="${esc(r.icon)}"></ha-icon></div>
          <div class="info">
            <div class="name">${esc(r.name)}</div>
            ${r.secondary ? `<div class="secondary">${esc(r.secondary)}</div>` : ""}
          </div>
          <div class="switch" data-idx="${i}"><ha-switch></ha-switch></div>
        </div>`
      )
      .join("");

    this.shadowRoot.innerHTML = `
      <style>${CARD_STYLES}</style>
      <ha-card>
        ${header}
        <div class="rows ${header ? "" : "no-title"}">${
          rows || `<div class="empty">Inga rum med lampor hittades</div>`
        }</div>
      </ha-card>`;

    this.shadowRoot.querySelectorAll(".switch").forEach((wrap) => {
      const sw = wrap.querySelector("ha-switch");
      const isAll = wrap.dataset.all;
      const idx = Number(wrap.dataset.idx);
      sw.checked = isAll ? anyOn : vm[idx].on;
      sw.disabled = isAll ? allDisabled : vm[idx].disabled;
      wrap.addEventListener("click", (ev) => ev.stopPropagation());
      sw.addEventListener("change", (ev) => {
        ev.stopPropagation();
        const lights = isAll
          ? this._rooms.flatMap((r) => r.lights)
          : this._rooms[idx].lights;
        this._call(ev.target.checked ? "turn_on" : "turn_off", lights);
      });
    });

    this.shadowRoot.querySelectorAll(".row").forEach((row) => {
      const open = () => this._openDetail(Number(row.dataset.idx));
      row.addEventListener("click", open);
      row.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          open();
        }
      });
    });
  }

  _call(service, lights, data = {}) {
    if (!lights.length) return;
    this._hass.callService("light", service, {
      entity_id: [...new Set(lights)],
      ...data,
    });
  }

  _moreInfo(entityId) {
    if (entityId) fireEvent(this, "hass-more-info", { entityId });
  }

  _openDetail(idx) {
    const room = this._rooms[idx];
    if (!room) return;
    const mode = this._config.detail_view;
    const useMoreInfo =
      mode === "more-info" ||
      (mode !== "card" && (room.entityIsGroup || room.lights.length <= 1));
    if (useMoreInfo) {
      this._moreInfo(room.entity || room.lights[0]);
      return;
    }
    if (this._dialog) this._dialog.close();
    this._dialog = document.createElement("room-lights-dialog");
    this._dialog.open(this, idx);
  }
}

const CARD_STYLES = `
  :host { display: block; }
  ha-card { padding: 0 0 12px; }
  .header {
    display: flex; align-items: center; justify-content: space-between;
    padding: 16px 16px 8px 16px; min-height: 24px;
  }
  .title {
    font-size: var(--ha-card-header-font-size, 24px);
    font-weight: var(--ha-font-weight-normal, 400);
    color: var(--ha-card-header-color, var(--primary-text-color));
    line-height: 1.3;
  }
  .rows { display: flex; flex-direction: column; gap: 8px; padding: 0 12px; }
  .rows.no-title { padding-top: 12px; }
  .row {
    display: flex; align-items: center; gap: 10px; padding: 10px;
    border-radius: var(--ha-card-border-radius, 12px);
    border: 1px solid var(--divider-color, rgba(255,255,255,0.12));
    background: var(--ha-card-background, var(--card-background-color));
    cursor: pointer; outline: none;
    transition: background-color 180ms ease-in-out;
    -webkit-tap-highlight-color: transparent;
  }
  .row:hover { background: rgba(var(--rgb-primary-text-color, 255,255,255), 0.04); }
  .row:focus-visible { box-shadow: 0 0 0 2px var(--primary-color); }
  .icon {
    --rlc-off: var(--state-light-inactive-color, var(--state-inactive-color, #6f6f6f));
    flex: none; width: 36px; height: 36px; border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    color: var(--rlc-off);
    background: color-mix(in srgb, var(--rlc-off) 20%, transparent);
    transition: color 180ms, background-color 180ms;
  }
  .row.on .icon {
    color: var(--rlc-color);
    background: color-mix(in srgb, var(--rlc-color) 20%, transparent);
  }
  .icon ha-icon { --mdc-icon-size: 24px; }
  .info { flex: 1; min-width: 0; display: flex; flex-direction: column; }
  .name {
    font-size: 14px; font-weight: 500; line-height: 20px;
    color: var(--primary-text-color);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .secondary {
    font-size: 12px; line-height: 16px; color: var(--secondary-text-color);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .switch { flex: none; display: flex; align-items: center; padding: 0 4px; }
  .empty { padding: 8px 4px; color: var(--secondary-text-color); }
`;

/* ------------------------------------------------------------------ */
/* Detaljvy för ett rum (när det saknas ljusgrupp)                     */
/* ------------------------------------------------------------------ */
const PRESETS = [
  { kelvin: 2000, show: "#ff8a1c" },
  { kelvin: 2700, show: "#ffc38f" },
  { kelvin: 4000, show: "#ffe4cf" },
  { kelvin: 6500, show: "#ffffff" },
  { rgb: [128, 170, 255], show: "#80aaff" },
  { rgb: [204, 153, 255], show: "#cc99ff" },
  { rgb: [255, 153, 238], show: "#ff99ee" },
  { rgb: [255, 102, 85], show: "#ff6655" },
];

class RoomLightsDialog extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._onKey = (ev) => {
      if (ev.key === "Escape") this.close();
    };
  }

  open(card, idx) {
    this._card = card;
    this._idx = idx;
    this._lightSig = null;
    document.body.appendChild(this);
    document.addEventListener("keydown", this._onKey);
    this._build();
    this.update();
    this.shadowRoot.querySelector(".close")?.focus();
  }

  close() {
    document.removeEventListener("keydown", this._onKey);
    this.remove();
    if (this._card && this._card._dialog === this) this._card._dialog = null;
  }

  get _hass() {
    return this._card._hass;
  }

  get _room() {
    return this._card._rooms?.[this._idx];
  }

  _build() {
    this.shadowRoot.innerHTML = `
      <style>${DIALOG_STYLES}</style>
      <div class="backdrop"></div>
      <div class="panel" role="dialog" aria-modal="true">
        <div class="top">
          <button class="close" aria-label="Stäng"><ha-icon icon="mdi:close"></ha-icon></button>
          <div class="heading">
            <div class="sub"></div>
            <div class="title"></div>
          </div>
        </div>
        <div class="value"></div>
        <div class="big-slider"><div class="fill"><div class="handle"></div></div></div>
        <div class="controls">
          <button class="power" aria-label="Av/på"><ha-icon icon="mdi:power"></ha-icon></button>
        </div>
        <div class="presets"></div>
        <div class="lights"></div>
      </div>`;
    const sr = this.shadowRoot;
    sr.querySelector(".backdrop").addEventListener("click", () => this.close());
    sr.querySelector(".close").addEventListener("click", () => this.close());
    sr.querySelector(".power").addEventListener("click", () => {
      const room = this._room;
      const anyOn = room.lights.some((l) => this._hass.states[l]?.state === "on");
      this._card._call(anyOn ? "turn_off" : "turn_on", room.lights);
    });

    const big = sr.querySelector(".big-slider");
    attachSlider(
      big,
      true,
      () => this._roomPct(),
      (p) => this._showBig(p),
      (p) => this._setRoomBrightness(p)
    );
  }

  _roomPct() {
    const on = this._room.lights
      .map((l) => this._hass.states[l])
      .filter((s) => s?.state === "on");
    if (!on.length) return 0;
    return Math.round(on.reduce((a, s) => a + brightnessPct(s), 0) / on.length);
  }

  _showBig(p) {
    const sr = this.shadowRoot;
    sr.querySelector(".big-slider .fill").style.height = `${p}%`;
    sr.querySelector(".value").textContent = p ? `${p} %` : "Av";
    sr.querySelector(".big-slider").setAttribute("aria-valuenow", p);
  }

  _setRoomBrightness(p) {
    const lights = this._room.lights;
    if (p === 0) return this._card._call("turn_off", lights);
    const dim = lights.filter((l) => isDimmable(this._hass.states[l]));
    const onoff = lights.filter((l) => !dim.includes(l));
    this._card._call("turn_on", dim, { brightness_pct: p });
    this._card._call("turn_on", onoff);
  }

  _applyPreset(preset) {
    const hass = this._hass;
    const lights = this._room.lights;
    const onLights = lights.filter((l) => hass.states[l]?.state === "on");
    const targets = onLights.length ? onLights : lights;
    if (preset.kelvin) {
      const t = targets.filter((l) => supportsTemp(hass.states[l]));
      this._card._call("turn_on", t, { color_temp_kelvin: preset.kelvin });
    } else {
      const t = targets.filter((l) => supportsColor(hass.states[l]));
      this._card._call("turn_on", t, { rgb_color: preset.rgb });
    }
  }

  _buildPresets() {
    const hass = this._hass;
    const states = this._room.lights.map((l) => hass.states[l]);
    const hasTemp = states.some(supportsTemp);
    const hasColor = states.some(supportsColor);
    const list = PRESETS.filter((p) => (p.kelvin ? hasTemp : hasColor));
    const box = this.shadowRoot.querySelector(".presets");
    box.innerHTML = list
      .map(
        (p, i) =>
          `<button class="chip" data-i="${i}" style="background:${p.show}"
             aria-label="${p.kelvin ? p.kelvin + " K" : "Färg"}"></button>`
      )
      .join("");
    box.querySelectorAll(".chip").forEach((b) =>
      b.addEventListener("click", () => this._applyPreset(list[Number(b.dataset.i)]))
    );
  }

  _buildLights() {
    const hass = this._hass;
    const box = this.shadowRoot.querySelector(".lights");
    box.innerHTML = this._room.lights
      .map(
        (l, i) => `
        <div class="light" data-i="${i}">
          <button class="l-icon" aria-label="Av/på"><ha-icon></ha-icon></button>
          <div class="l-info" role="button" tabindex="0">
            <div class="l-name">${esc(
              hass.states[l]?.attributes?.friendly_name || l
            )}</div>
            <div class="l-state"></div>
          </div>
          <div class="l-ctrl"></div>
        </div>`
      )
      .join("");

    box.querySelectorAll(".light").forEach((row) => {
      const eid = this._room.lights[Number(row.dataset.i)];
      const st = hass.states[eid];
      row.querySelector(".l-icon").addEventListener("click", () =>
        this._card._call("toggle", [eid])
      );
      const info = row.querySelector(".l-info");
      const openInfo = () => {
        this.close();
        this._card._moreInfo(eid);
      };
      info.addEventListener("click", openInfo);
      info.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter") openInfo();
      });

      const ctrl = row.querySelector(".l-ctrl");
      if (isDimmable(st)) {
        ctrl.innerHTML = `<div class="small-slider"><div class="fill"><div class="handle"></div></div></div>`;
        const s = ctrl.firstElementChild;
        attachSlider(
          s,
          false,
          () => brightnessPct(this._hass.states[eid]),
          (p) => (s.firstElementChild.style.width = `${p}%`),
          (p) =>
            p === 0
              ? this._card._call("turn_off", [eid])
              : this._card._call("turn_on", [eid], { brightness_pct: p })
        );
      } else {
        ctrl.innerHTML = `<ha-switch></ha-switch>`;
        ctrl.firstElementChild.addEventListener("change", (ev) =>
          this._card._call(ev.target.checked ? "turn_on" : "turn_off", [eid])
        );
      }
    });
  }

  update() {
    const room = this._room;
    if (!room || !this.isConnected) return this.close();
    const hass = this._hass;
    const sr = this.shadowRoot;

    const sig = room.lights.join(",");
    if (sig !== this._lightSig) {
      this._lightSig = sig;
      this._buildPresets();
      this._buildLights();
    }

    const states = room.lights.map((l) => hass.states[l]);
    const onStates = states.filter((s) => s?.state === "on");
    const color = onStates.length
      ? lightColor(onStates.find((s) => s.attributes.rgb_color) || onStates[0])
      : "var(--state-light-active-color, #ffc107)";
    sr.querySelector(".panel").style.setProperty("--rlc-color", color);
    sr.querySelector(".sub").textContent = `${onStates.length} av ${states.length} lampor på`;
    sr.querySelector(".title").textContent = room.name;
    sr.querySelector(".power").classList.toggle("active", onStates.length > 0);

    if (!sr.querySelector(".big-slider").dataset.dragging) {
      this._showBig(this._roomPct());
    }

    sr.querySelectorAll(".light").forEach((row) => {
      const st = states[Number(row.dataset.i)];
      const on = st?.state === "on";
      const unavailable = !st || UNAVAILABLE.includes(st.state);
      const pct = brightnessPct(st);
      row.style.setProperty("--l-color", on ? lightColor(st) : "");
      row.classList.toggle("on", on);
      row.querySelector(".l-icon ha-icon").setAttribute(
        "icon",
        st?.attributes?.icon || (on ? "mdi:lightbulb" : "mdi:lightbulb-outline")
      );
      row.querySelector(".l-state").textContent = unavailable
        ? "Ej tillgänglig"
        : on
        ? isDimmable(st) ? `På · ${pct} %` : "På"
        : "Av";
      const s = row.querySelector(".small-slider");
      if (s && !s.dataset.dragging) {
        s.firstElementChild.style.width = `${pct}%`;
        s.setAttribute("aria-valuenow", pct);
      }
      const sw = row.querySelector("ha-switch");
      if (sw) {
        sw.checked = on;
        sw.disabled = unavailable;
      }
    });
  }
}

const DIALOG_STYLES = `
  :host {
    position: fixed; inset: 0; z-index: 1000;
    display: flex; align-items: center; justify-content: center;
    font-family: var(--ha-font-family-body, Roboto, sans-serif);
  }
  .backdrop { position: absolute; inset: 0; background: rgba(0,0,0,0.55); }
  .panel {
    position: relative; box-sizing: border-box;
    width: min(420px, 100vw); max-height: 92vh; overflow-y: auto;
    padding: 16px 20px 20px;
    border-radius: var(--ha-dialog-border-radius, 28px);
    background: var(--ha-dialog-surface-background, var(--card-background-color, #1c1c1c));
    color: var(--primary-text-color);
    box-shadow: 0 10px 40px rgba(0,0,0,0.5);
  }
  @media (max-width: 450px) {
    .panel { width: 100vw; height: 100%; max-height: none; border-radius: 0; }
  }
  button {
    font: inherit; color: inherit; background: none; border: none;
    cursor: pointer; padding: 0;
  }
  .top { display: flex; align-items: center; gap: 12px; }
  .close { width: 40px; height: 40px; border-radius: 50%; display: flex; align-items: center; justify-content: center; }
  .close:hover { background: rgba(var(--rgb-primary-text-color, 255,255,255), 0.08); }
  .heading { min-width: 0; }
  .sub { font-size: 13px; color: var(--secondary-text-color); }
  .title { font-size: 20px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .value { text-align: center; font-size: 36px; margin: 20px 0 16px; }
  .big-slider {
    position: relative; margin: 0 auto; width: 130px; height: 320px;
    border-radius: 40px; overflow: hidden; touch-action: none; cursor: pointer;
    background: color-mix(in srgb, var(--rlc-color) 22%, transparent);
    outline: none;
  }
  .big-slider:focus-visible { box-shadow: 0 0 0 2px var(--primary-color); }
  .big-slider .fill {
    position: absolute; left: 0; right: 0; bottom: 0;
    background: var(--rlc-color); transition: height 150ms;
  }
  .big-slider[data-dragging] .fill { transition: none; }
  .big-slider .handle {
    position: absolute; top: 16px; left: 50%; transform: translateX(-50%);
    width: 50px; height: 4px; border-radius: 2px; background: rgba(255,255,255,0.9);
  }
  .controls { display: flex; justify-content: center; margin: 20px 0 12px; }
  .power {
    width: 52px; height: 52px; border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    background: rgba(var(--rgb-primary-text-color, 255,255,255), 0.08);
  }
  .power.active { background: var(--rlc-color); color: #000; }
  .presets {
    display: grid; grid-template-columns: repeat(4, 40px); gap: 16px 24px;
    justify-content: center; margin: 8px 0 20px;
  }
  .presets:empty { display: none; }
  .chip { width: 40px; height: 40px; border-radius: 50%; box-shadow: inset 0 0 0 1px rgba(0,0,0,0.2); }
  .chip:hover { transform: scale(1.08); }
  .lights { display: flex; flex-direction: column; gap: 8px; }
  .light {
    display: flex; align-items: center; gap: 10px; padding: 8px 10px;
    border: 1px solid var(--divider-color, rgba(255,255,255,0.12));
    border-radius: 12px;
    --l-off: var(--state-light-inactive-color, var(--state-inactive-color, #6f6f6f));
  }
  .l-icon {
    flex: none; width: 36px; height: 36px; border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    color: var(--l-off); background: color-mix(in srgb, var(--l-off) 20%, transparent);
  }
  .light.on .l-icon {
    color: var(--l-color); background: color-mix(in srgb, var(--l-color) 20%, transparent);
  }
  .l-info { flex: 1 1 40%; min-width: 0; cursor: pointer; outline: none; }
  .l-name { font-size: 14px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .l-state { font-size: 12px; color: var(--secondary-text-color); }
  .l-ctrl { flex: 1 1 45%; display: flex; justify-content: flex-end; }
  .small-slider {
    position: relative; width: 100%; height: 36px; border-radius: 10px;
    overflow: hidden; touch-action: none; cursor: pointer; outline: none;
    background: color-mix(in srgb, var(--l-color, var(--l-off)) 22%, transparent);
  }
  .small-slider:focus-visible { box-shadow: 0 0 0 2px var(--primary-color); }
  .small-slider .fill {
    position: absolute; left: 0; top: 0; bottom: 0;
    background: var(--l-color, var(--l-off)); transition: width 150ms;
  }
  .small-slider[data-dragging] .fill { transition: none; }
  .small-slider .handle {
    position: absolute; right: 6px; top: 50%; transform: translateY(-50%);
    width: 4px; height: 20px; border-radius: 2px; background: rgba(255,255,255,0.9);
  }
`;

/* ------------------------------------------------------------------ */
/* Visuell redigerare                                                  */
/* ------------------------------------------------------------------ */
const LABELS = {
  title: "Rubrik",
  show_header_toggle: "Brytare för alla rum i rubriken",
  show_lights_count: "Visa antal tända lampor (t.ex. 2/3 på)",
  use_area_icon: "Använd områdenas ikoner i stället för lampikonen",
  detail_view: "Detaljvy vid tryck",
  area: "Område",
  name: "Namn (valfritt)",
  icon: "Ikon (valfri, ersätter kortets val)",
  lights: "Lampor",
  entity: "Ljusgrupp för detaljvyn (valfritt)",
  temperature: "Temperatursensor",
  humidity: "Fuktsensor",
  hide_temperature: "Dölj temperatur",
  hide_humidity: "Dölj fuktighet",
};

const HELPERS = {
  lights:
    "Fylls i automatiskt när du väljer område. Töm fältet för att alltid följa områdets lampor.",
  entity:
    "Om du väljer en ljusgrupp öppnas Home Assistants egen detaljvy för den.",
  temperature: "Fylls i automatiskt när du väljer område.",
  humidity: "Fylls i automatiskt när du väljer område.",
  detail_view:
    "Automatiskt: ljusgruppens vy om det finns en, annars kortets egen vy med alla lampor.",
};

const MAIN_SCHEMA = [
  { name: "title", selector: { text: {} } },
  { name: "show_header_toggle", selector: { boolean: {} } },
  { name: "show_lights_count", selector: { boolean: {} } },
  { name: "use_area_icon", selector: { boolean: {} } },
  {
    name: "detail_view",
    selector: {
      select: {
        mode: "dropdown",
        options: [
          { value: "auto", label: "Automatiskt" },
          { value: "card", label: "Alltid kortets egen vy" },
          { value: "more-info", label: "Alltid Home Assistants vy" },
        ],
      },
    },
  },
];

const ROOM_SCHEMA = [
  { name: "area", selector: { area: {} } },
  { name: "name", selector: { text: {} } },
  { name: "icon", selector: { icon: {} } },
  { name: "lights", selector: { entity: { multiple: true, filter: { domain: "light" } } } },
  { name: "entity", selector: { entity: { filter: { domain: "light" } } } },
  {
    name: "temperature",
    selector: { entity: { filter: { domain: "sensor", device_class: "temperature" } } },
  },
  { name: "hide_temperature", selector: { boolean: {} } },
  {
    name: "humidity",
    selector: { entity: { filter: { domain: "sensor", device_class: "humidity" } } },
  },
  { name: "hide_humidity", selector: { boolean: {} } },
];

class RoomLightsCardEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._expanded = new Set();
  }

  setConfig(config) {
    const json = JSON.stringify(config);
    if (json === this._json) return;
    this._json = json;
    this._config = JSON.parse(json);
    this._config.rooms = (this._config.rooms || []).map((r) =>
      typeof r === "string" ? { area: r } : r
    );
    this._render();
  }

  set hass(hass) {
    this._hass = hass;
    this.shadowRoot.querySelectorAll("ha-form").forEach((f) => (f.hass = hass));
    if (!this._rendered && this._config) this._render();
    else this._updateLabels();
  }

  _emit() {
    // Skicka en djup kopia: Home Assistant fryser objektet den får
    const cfg = JSON.parse(JSON.stringify(this._config));
    if (!cfg.rooms.length) delete cfg.rooms;
    this._json = JSON.stringify(cfg);
    fireEvent(this, "config-changed", { config: cfg });
  }

  _roomLabel(rc) {
    return (
      rc.name ||
      (rc.area && this._hass?.areas?.[rc.area]?.name) ||
      (rc.lights?.length
        ? `${rc.lights.length} lampor`
        : rc.entity && this._hass?.states[rc.entity]?.attributes?.friendly_name) ||
      "Nytt rum"
    );
  }

  _roomData(rc) {
    return {
      ...rc,
      temperature: typeof rc.temperature === "string" ? rc.temperature : undefined,
      humidity: typeof rc.humidity === "string" ? rc.humidity : undefined,
      hide_temperature: rc.temperature === false,
      hide_humidity: rc.humidity === false,
    };
  }

  _roomFromForm(v) {
    const r = {};
    if (v.area) r.area = v.area;
    if (v.name) r.name = v.name;
    if (v.icon) r.icon = v.icon;
    if (v.lights?.length) r.lights = v.lights;
    if (v.entity) r.entity = v.entity;
    if (v.hide_temperature) r.temperature = false;
    else if (v.temperature) r.temperature = v.temperature;
    if (v.hide_humidity) r.humidity = false;
    else if (v.humidity) r.humidity = v.humidity;
    return r;
  }

  _makeForm(schema, data, onChange) {
    const form = document.createElement("ha-form");
    form.hass = this._hass;
    form.schema = schema;
    form.data = data;
    form.computeLabel = (s) => LABELS[s.name] || s.name;
    form.computeHelper = (s) => HELPERS[s.name];
    form.addEventListener("value-changed", (ev) => {
      ev.stopPropagation();
      onChange(ev.detail.value);
    });
    return form;
  }

  _updateLabels() {
    this.shadowRoot.querySelectorAll(".room").forEach((el) => {
      const rc = this._config.rooms[Number(el.dataset.i)];
      if (rc) el.querySelector(".room-label").textContent = this._roomLabel(rc);
    });
  }

  _render() {
    if (!this._config || !this._hass) return;
    this._rendered = true;
    const rooms = this._config.rooms;
    const sr = this.shadowRoot;
    sr.innerHTML = `
      <style>${EDITOR_STYLES}</style>
      <div class="main"></div>
      <div class="section-title">Rum</div>
      ${
        rooms.length
          ? ""
          : `<div class="note">Inga rum valda – alla områden som har lampor visas automatiskt.
               Lägg till rum nedan för att välja själv.</div>`
      }
      <div class="rooms">
        ${rooms
          .map(
            (rc, i) => `
          <div class="room ${this._expanded.has(i) ? "open" : ""}" data-i="${i}">
            <div class="room-head">
              <button class="expand" data-act="toggle">
                <ha-icon icon="mdi:chevron-${this._expanded.has(i) ? "up" : "down"}"></ha-icon>
                <span class="room-label">${esc(this._roomLabel(rc))}</span>
              </button>
              <button class="ib" data-act="up" ${i === 0 ? "disabled" : ""} title="Flytta upp"><ha-icon icon="mdi:arrow-up"></ha-icon></button>
              <button class="ib" data-act="down" ${i === rooms.length - 1 ? "disabled" : ""} title="Flytta ned"><ha-icon icon="mdi:arrow-down"></ha-icon></button>
              <button class="ib" data-act="delete" title="Ta bort"><ha-icon icon="mdi:delete-outline"></ha-icon></button>
            </div>
            <div class="room-body"></div>
          </div>`
          )
          .join("")}
      </div>
      <div class="actions">
        <button class="btn" data-act="add"><ha-icon icon="mdi:plus"></ha-icon> Lägg till rum</button>
        ${
          rooms.length
            ? ""
            : `<button class="btn" data-act="add-all"><ha-icon icon="mdi:home-plus-outline"></ha-icon> Lägg till alla områden med lampor</button>`
        }
      </div>`;

    sr.querySelector(".main").appendChild(
      this._makeForm(
        MAIN_SCHEMA,
        {
          show_header_toggle: true,
          show_lights_count: false,
          use_area_icon: false,
          detail_view: "auto",
          ...this._config,
        },
        (v) => {
          for (const k of ["title", "show_header_toggle", "show_lights_count", "use_area_icon", "detail_view"]) {
            if (v[k] === undefined || v[k] === "") delete this._config[k];
            else this._config[k] = v[k];
          }
          this._emit();
        }
      )
    );

    sr.querySelectorAll(".room").forEach((el) => {
      const i = Number(el.dataset.i);
      if (this._expanded.has(i)) {
        const form = this._makeForm(ROOM_SCHEMA, this._roomData(rooms[i]), (v) => {
            const prevArea = this._config.rooms[i]?.area;
            if (v.area && v.area !== prevArea) {
              const found = detectArea(this._hass, v.area);
              v = { ...v, lights: found.lights, entity: found.entity };
              if (!v.hide_temperature) v.temperature = found.temperature;
              if (!v.hide_humidity) v.humidity = found.humidity;
            }
            this._config.rooms[i] = this._roomFromForm(v);
            form.data = this._roomData(this._config.rooms[i]);
            el.querySelector(".room-label").textContent = this._roomLabel(
              this._config.rooms[i]
            );
            this._emit();
          });
        el.querySelector(".room-body").appendChild(form);
      }
      el.querySelectorAll("[data-act]").forEach((b) =>
        b.addEventListener("click", () => this._roomAction(b.dataset.act, i))
      );
    });

    sr.querySelector('[data-act="add"]').addEventListener("click", () => {
      this._config.rooms.push({});
      this._expanded.add(this._config.rooms.length - 1);
      this._emit();
      this._render();
    });
    sr.querySelector('[data-act="add-all"]')?.addEventListener("click", () => {
      this._config.rooms = areasWithLights(this._hass).map((a) => ({ area: a.area_id }));
      this._expanded.clear();
      this._emit();
      this._render();
    });
  }

  _roomAction(act, i) {
    const rooms = this._config.rooms;
    const swap = (a, b) => {
      [rooms[a], rooms[b]] = [rooms[b], rooms[a]];
      const ea = this._expanded.has(a);
      const eb = this._expanded.has(b);
      this._expanded.delete(a);
      this._expanded.delete(b);
      if (ea) this._expanded.add(b);
      if (eb) this._expanded.add(a);
    };
    if (act === "toggle") {
      this._expanded.has(i) ? this._expanded.delete(i) : this._expanded.add(i);
      this._render();
      return;
    }
    if (act === "up" && i > 0) swap(i, i - 1);
    else if (act === "down" && i < rooms.length - 1) swap(i, i + 1);
    else if (act === "delete") {
      rooms.splice(i, 1);
      this._expanded = new Set(
        [...this._expanded].filter((x) => x !== i).map((x) => (x > i ? x - 1 : x))
      );
    } else return;
    this._emit();
    this._render();
  }
}

const EDITOR_STYLES = `
  :host { display: block; }
  .section-title { font-size: 16px; font-weight: 500; margin: 24px 0 8px; }
  .note { color: var(--secondary-text-color); font-size: 14px; margin-bottom: 12px; }
  .rooms { display: flex; flex-direction: column; gap: 8px; }
  .room { border: 1px solid var(--divider-color); border-radius: 12px; }
  .room-head { display: flex; align-items: center; gap: 4px; padding: 4px 4px 4px 8px; }
  .room-body { padding: 0 12px; }
  .room.open .room-body { padding: 4px 12px 12px; }
  button {
    font: inherit; color: var(--primary-text-color); background: none;
    border: none; cursor: pointer;
  }
  button[disabled] { opacity: 0.3; cursor: default; }
  .expand {
    flex: 1; display: flex; align-items: center; gap: 8px; text-align: left;
    padding: 8px 4px; font-size: 15px; min-width: 0;
  }
  .room-label { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ib {
    width: 40px; height: 40px; border-radius: 50%;
    display: flex; align-items: center; justify-content: center;
    color: var(--secondary-text-color);
  }
  .ib:not([disabled]):hover { background: rgba(var(--rgb-primary-text-color, 255,255,255), 0.08); }
  .actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 12px; }
  .btn {
    display: inline-flex; align-items: center; gap: 6px;
    padding: 8px 14px; border-radius: 20px;
    color: var(--primary-color);
    border: 1px solid var(--divider-color);
  }
  .btn:hover { background: rgba(var(--rgb-primary-color, 3,169,244), 0.08); }
`;

/* ------------------------------------------------------------------ */
customElements.define("room-lights-card", RoomLightsCard);
customElements.define("room-lights-dialog", RoomLightsDialog);
customElements.define("room-lights-card-editor", RoomLightsCardEditor);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "room-lights-card",
  name: "Room Lights Card",
  description:
    "Lista med rum: temperatur/fuktighet, en brytare för alla lampor och detaljvy vid tryck.",
  preview: true,
  documentationURL: "https://github.com/Postafen/room-lights-card",
});

console.info(
  `%c ROOM-LIGHTS-CARD %c v${RLC_VERSION} `,
  "color:#fff;background:#ff9800;font-weight:700",
  "color:#ff9800;background:#222"
);
