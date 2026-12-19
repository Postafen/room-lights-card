/*
 * Room Lights Card – en lista med rum där varje rad visar temperatur/fuktighet
 * och har en brytare som styr alla lampor i rummet.
 * https://github.com/Postafen/room-lights-card
 */
const RLC_VERSION = "1.0.0";

const UNAVAILABLE = ["unavailable", "unknown"];

const isGroup = (stateObj) =>
  !!stateObj && Array.isArray(stateObj.attributes?.entity_id);

class RoomLightsCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._vmSig = null;
  }

  static getStubConfig() {
    return { title: "Rum" };
  }

  setConfig(config) {
    if (!config) throw new Error("Ogiltig konfiguration");
    if (config.rooms !== undefined && !Array.isArray(config.rooms)) {
      throw new Error("'rooms' måste vara en lista");
    }
    this._config = {
      show_header_toggle: true,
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
  }

  getCardSize() {
    return 1 + (this._rooms ? this._rooms.length : 3);
  }

  getGridOptions() {
    return { columns: 12, min_columns: 6 };
  }

  /* ---------- Ladda HA:s ha-switch om den inte redan finns ---------- */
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
      /* ignoreras – ha-switch laddas ändå av andra kort */
    }
  }

  /* ---------- Hitta rum, lampor och sensorer ---------- */
  _entityArea(eid) {
    const ent = this._hass.entities?.[eid];
    if (!ent) return undefined;
    if (ent.area_id) return ent.area_id;
    const dev = ent.device_id && this._hass.devices?.[ent.device_id];
    return dev?.area_id || undefined;
  }

  _indexAreas() {
    const hass = this._hass;
    const byArea = {};
    for (const eid of Object.keys(hass.states)) {
      const domain = eid.split(".")[0];
      if (domain !== "light" && domain !== "sensor") continue;
      const reg = hass.entities?.[eid];
      if (reg && (reg.hidden || reg.entity_category)) continue;
      const area = this._entityArea(eid);
      if (!area) continue;
      const a = (byArea[area] ||= { lights: [], temp: [], hum: [] });
      if (domain === "light") a.lights.push(eid);
      else {
        const dc = hass.states[eid].attributes?.device_class;
        if (dc === "temperature") a.temp.push(eid);
        else if (dc === "humidity") a.hum.push(eid);
      }
    }
    return byArea;
  }

  _resolveRooms() {
    const hass = this._hass;
    const cfg = this._config;
    const byArea = this._indexAreas();
    const empty = { lights: [], temp: [], hum: [] };

    let roomCfgs = cfg.rooms;
    if (!roomCfgs) {
      // Automatiskt läge: alla områden som har lampor
      const areas = Object.values(hass.areas || {});
      roomCfgs = areas
        .filter(
          (a) =>
            byArea[a.area_id]?.lights.length &&
            !cfg.exclude_areas.includes(a.area_id) &&
            !cfg.exclude_areas.includes(a.name)
        )
        .sort((a, b) => a.name.localeCompare(b.name, hass.locale?.language))
        .map((a) => ({ area: a.area_id }));
    }

    return roomCfgs.map((raw) => {
      const rc = typeof raw === "string" ? { area: raw } : raw;
      const areaReg = rc.area ? hass.areas?.[rc.area] : undefined;
      const info = rc.area ? byArea[rc.area] || empty : empty;

      let lights = rc.lights
        ? [].concat(rc.lights)
        : rc.entity && !rc.area
        ? [rc.entity]
        : info.lights.slice();

      const groups = lights.filter((l) => isGroup(hass.states[l]));
      const entity =
        rc.entity ||
        (lights.length === 1 ? lights[0] : groups[0] || lights[0]);

      // Alla faktiska lampor (grupper expanderas) för att räkna på/av
      const all = new Set();
      const add = (l) => {
        const st = hass.states[l];
        if (isGroup(st)) st.attributes.entity_id.forEach(add);
        else if (l.startsWith("light.")) all.add(l);
      };
      lights.forEach(add);
      if (entity) add(entity);

      const pick = (explicit, areaField, list) => {
        if (explicit === false) return undefined;
        if (explicit) return explicit;
        if (areaReg?.[areaField] && hass.states[areaReg[areaField]])
          return areaReg[areaField];
        return list[0];
      };

      return {
        name:
          rc.name ||
          areaReg?.name ||
          hass.states[entity]?.attributes?.friendly_name ||
          rc.area ||
          entity ||
          "?",
        icon: rc.icon || "mdi:lightbulb",
        entity,
        lights: [...all],
        temperature: pick(rc.temperature, "temperature_entity_id", info.temp),
        humidity: pick(rc.humidity, "humidity_entity_id", info.hum),
      };
    });
  }

  /* ---------- Formatering ---------- */
  _fmt(eid) {
    const st = eid && this._hass.states[eid];
    if (!st || UNAVAILABLE.includes(st.state)) return null;
    if (this._hass.formatEntityState) return this._hass.formatEntityState(st);
    const unit = st.attributes.unit_of_measurement;
    return unit ? `${st.state} ${unit}` : st.state;
  }

  _buildViewModel() {
    const hass = this._hass;
    this._rooms = this._resolveRooms();
    return this._rooms.map((r) => {
      const states = r.lights.map((l) => hass.states[l]).filter(Boolean);
      const available = states.filter((s) => !UNAVAILABLE.includes(s.state));
      const onLights = available.filter((s) => s.state === "on");
      const on = onLights.length > 0;

      let color = null;
      if (on) {
        const rgb = onLights.find((s) => s.attributes.rgb_color)?.attributes
          .rgb_color;
        color = rgb
          ? `rgb(${rgb.join(",")})`
          : "var(--state-light-active-color, var(--amber-color, #ffc107))";
      }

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
        color,
        disabled: !available.length,
        secondary: parts.join(" · "),
      };
    });
  }

  /* ---------- Rendering ---------- */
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
    const esc = (s) =>
      String(s).replace(/[&<>"']/g, (c) => ({
        "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
      })[c]);

    const header =
      cfg.title || cfg.show_header_toggle
        ? `<div class="header">
            <div class="title">${cfg.title ? esc(cfg.title) : ""}</div>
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
      <style>${RoomLightsCard.styles}</style>
      <ha-card>
        ${header}
        <div class="rows ${cfg.title ? "" : "no-title"}">${
          rows || `<div class="empty">Inga rum med lampor hittades</div>`
        }</div>
      </ha-card>`;

    // Sätt brytarnas läge och koppla händelser
    this.shadowRoot.querySelectorAll(".switch").forEach((wrap) => {
      const sw = wrap.querySelector("ha-switch");
      const isAll = wrap.dataset.all;
      const idx = Number(wrap.dataset.idx);
      sw.checked = isAll ? anyOn : vm[idx].on;
      sw.disabled = isAll ? allDisabled : vm[idx].disabled;
      wrap.addEventListener("click", (ev) => ev.stopPropagation());
      sw.addEventListener("change", (ev) => {
        ev.stopPropagation();
        const turnOn = ev.target.checked;
        const lights = isAll
          ? this._rooms.flatMap((r) => r.lights)
          : this._rooms[idx].lights;
        this._toggle(lights, turnOn);
      });
    });

    this.shadowRoot.querySelectorAll(".row").forEach((row) => {
      const open = () => this._moreInfo(Number(row.dataset.idx));
      row.addEventListener("click", open);
      row.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          open();
        }
      });
    });
  }

  _toggle(lights, on) {
    if (!lights.length) return;
    this._hass.callService("light", on ? "turn_on" : "turn_off", {
      entity_id: [...new Set(lights)],
    });
  }

  _moreInfo(idx) {
    const room = this._rooms[idx];
    const entityId = room?.entity || room?.lights[0];
    if (!entityId) return;
    this.dispatchEvent(
      new CustomEvent("hass-more-info", {
        detail: { entityId },
        bubbles: true,
        composed: true,
      })
    );
  }
}

RoomLightsCard.styles = `
  :host { display: block; }
  ha-card { padding: 0 0 12px; }
  .header {
    display: flex; align-items: center; justify-content: space-between;
    padding: 16px 16px 8px 16px;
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
    display: flex; align-items: center; gap: 10px;
    padding: 10px;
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

customElements.define("room-lights-card", RoomLightsCard);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "room-lights-card",
  name: "Room Lights Card",
  description:
    "Lista med rum: temperatur/fuktighet, en brytare för alla lampor och detaljvy vid tryck.",
  preview: false,
  documentationURL: "https://github.com/Postafen/room-lights-card",
});

console.info(
  `%c ROOM-LIGHTS-CARD %c v${RLC_VERSION} `,
  "color:#fff;background:#ff9800;font-weight:700",
  "color:#ff9800;background:#222"
);
