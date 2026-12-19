/*
 * Room Lights Card – en lista med rum där varje rad visar temperatur/fuktighet
 * och har en brytare som styr alla lampor i rummet.
 * https://github.com/Postafen/room-lights-card
 */
const RLC_VERSION = "2.1.2";

const UNAVAILABLE = ["unavailable", "unknown"];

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

const lightColor = (st) => {
  const rgb = st?.attributes?.rgb_color;
  return rgb
    ? `rgb(${rgb.join(",")})`
    : "var(--state-light-active-color, var(--amber-color, #ffc107))";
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
  const groups = info.lights.filter((l) => isGroup(hass.states[l]));
  const singles = info.lights.filter((l) => !isGroup(hass.states[l]));
  return {
    // Ljusgrupp i första hand, annars rummets enda lampa
    entity: groups[0] || (singles.length === 1 ? singles[0] : undefined),
    lightCount: singles.length,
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

    const detected = rc.area ? detectArea(hass, rc.area) : {};
    const entity = rc.entity || rc.lights?.[0] || detected.entity || info.lights[0];
    // Äldre konfiguration med 'lights' styr fortfarande alla de lamporna
    const targets = rc.lights?.length ? [].concat(rc.lights) : entity ? [entity] : [];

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
      lights: targets,
      temperature: pick(rc.temperature, "temperature_entity_id", info.temp),
      humidity: pick(rc.humidity, "humidity_entity_id", info.hum),
    };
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
    // Nyare Home Assistant: ha-entity-toggle hämtar sitt tjänste-API via
    // Lit-context ("hassApi"). Vi svarar själva så att brytaren styr rummets
    // lampor i stället för den låtsade entiteten.
    this.shadowRoot.addEventListener("context-request", (ev) => {
      if (ev.context !== "hassApi") return;
      const wrap = ev.composedPath()[0]?.closest?.(".toggle");
      if (!wrap) return;
      ev.stopPropagation();
      const api = {
        ...this._realApi(),
        callService: this._makeCallService(() => this._toggleLights(wrap)),
      };
      ev.callback(api, ev.subscribe ? () => {} : undefined);
    });
  }

  _realApi() {
    let api;
    const e = new Event("context-request", { bubbles: true, composed: true });
    e.context = "hassApi";
    e.subscribe = false;
    e.callback = (v) => (api = v);
    this.dispatchEvent(e);
    return api || {};
  }

  _toggleLights(wrap) {
    if (!this._rooms) return [];
    return wrap.dataset.all
      ? this._rooms.flatMap((r) => r.lights)
      : this._rooms[Number(wrap.dataset.idx)]?.lights || [];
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

  async _ensureSwitchLoaded() {
    if (
      (customElements.get("ha-switch") && customElements.get("ha-entity-toggle")) ||
      RoomLightsCard._switchLoading
    )
      return;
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
                ? `<div class="toggle" data-all="1"><ha-entity-toggle></ha-entity-toggle></div>`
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
          <div class="toggle" data-idx="${i}"><ha-entity-toggle></ha-entity-toggle></div>
        </div>`
      )
      .join("");

    this.shadowRoot.innerHTML = `
      <style>${CARD_STYLES}</style>
      <ha-card>
        ${header}
        <div class="rows ${header ? "" : "no-title"} ${cfg.icon_background ? "bg" : ""}">${
          rows || `<div class="empty">Inga rum med lampor hittades</div>`
        }</div>
      </ha-card>`;

    // Radernas brytare: Home Assistants egen ha-entity-toggle, så att de
    // ser exakt ut som i entitetskortet. Den får ett "rum" som entitet och
    // en hass vars callService styr alla rummets lampor.
    this.shadowRoot.querySelectorAll(".toggle").forEach((wrap) => {
      const isAll = !!wrap.dataset.all;
      const idx = Number(wrap.dataset.idx);
      const t = wrap.querySelector("ha-entity-toggle");
      wrap.addEventListener("click", (ev) => ev.stopPropagation());
      t.hass = { ...this._hass, callService: this._makeCallService(() => this._toggleLights(wrap)) };
      t.stateObj = isAll
        ? this._roomStateObj("all", { name: cfg.title || "Alla", on: anyOn, disabled: allDisabled })
        : this._roomStateObj(idx, vm[idx]);
    });

    this.shadowRoot.querySelectorAll(".row").forEach((row) => {
      const open = () => this._openDetail(Number(row.dataset.idx));
      row.addEventListener("click", (ev) => {
        // Tryck/klick (inte tangentbord): släpp fokus så att ingen fokusram
        // visas när detaljvyn stängs och fokus återställs (t.ex. på iOS).
        if (ev.detail > 0 || ev.pointerType) row.blur();
        open();
      });
      row.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          open();
        }
      });
    });
  }

  _roomStateObj(idx, r) {
    return {
      entity_id: `light.room_lights_card_${idx}`,
      state: r.disabled ? "unavailable" : r.on ? "on" : "off",
      attributes: { friendly_name: r.name },
      last_changed: "",
      last_updated: "",
      context: { id: "" },
    };
  }

  _makeCallService(getLights) {
    return (domain, service) => {
      const lights = getLights();
      const s =
        service === "toggle"
          ? lights.some((l) => this._hass.states[l]?.state === "on")
            ? "turn_off"
            : "turn_on"
          : service;
      return this._call(s, lights);
    };
  }

  _call(service, lights, data = {}) {
    if (!lights.length) return Promise.resolve();
    return this._hass.callService("light", service, {
      entity_id: [...new Set(lights)],
      ...data,
    });
  }

  _moreInfo(entityId) {
    if (entityId) fireEvent(this, "hass-more-info", { entityId });
  }

  _openDetail(idx) {
    const room = this._rooms[idx];
    if (room) this._moreInfo(room.entity || room.lights[0]);
  }
}

const CARD_STYLES = `
  :host { display: block; }
  ha-card { padding: 0 0 16px; }
  .header {
    display: flex; align-items: center; justify-content: space-between;
    padding: 12px 16px 16px; min-height: 48px; box-sizing: border-box;
  }
  .title {
    font-size: var(--ha-card-header-font-size, 24px);
    font-weight: var(--ha-font-weight-normal, 400);
    color: var(--ha-card-header-color, var(--primary-text-color));
    line-height: 48px; letter-spacing: -0.012em;
  }
  .rows { display: flex; flex-direction: column; gap: 8px; padding: 0 16px; margin-top: -8px; }
  .rows.no-title { margin-top: 0; padding-top: 16px; }
  .row {
    display: flex; align-items: center; height: 40px;
    cursor: pointer; outline: none;
    -webkit-tap-highlight-color: transparent;
  }
  .row:focus-visible { box-shadow: 0 0 0 2px var(--primary-color); border-radius: 4px; }
  .icon {
    flex: none; width: 40px; height: 40px;
    display: flex; align-items: center; justify-content: center;
    color: var(--state-icon-color, var(--paper-item-icon-color, #44739e));
    transition: color 180ms;
  }
  .row.on .icon { color: var(--rlc-color); }
  .bg .icon {
    width: 36px; height: 36px; margin: 2px; border-radius: 50%;
    background: color-mix(in srgb, var(--state-icon-color, #44739e) 15%, transparent);
    transition: color 180ms, background-color 180ms;
  }
  .bg .row.on .icon {
    background: color-mix(in srgb, var(--rlc-color) 20%, transparent);
  }
  .bg .info { padding-left: 18px; }
  .icon ha-icon { --mdc-icon-size: 24px; }
  .info {
    flex: 1; min-width: 0; padding-left: 16px;
    display: flex; flex-direction: column; justify-content: center;
  }
  .name {
    font-size: var(--ha-font-size-m, 14px); font-weight: 400; line-height: 20px;
    color: var(--primary-text-color);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .secondary {
    font-size: 12px; line-height: 16px; color: var(--secondary-text-color);
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
  }
  .toggle { flex: none; display: flex; align-items: center; }
  .empty { padding: 8px 4px; color: var(--secondary-text-color); }
`;

/* ------------------------------------------------------------------ */
/* Visuell redigerare                                                  */
/* ------------------------------------------------------------------ */
const LABELS = {
  title: "Rubrik",
  show_header_toggle: "Brytare för alla rum i rubriken",
  show_lights_count: "Visa antal tända lampor (t.ex. 2/3 på)",
  use_area_icon: "Använd områdenas ikoner i stället för lampikonen",
  icon_background: "Rund bakgrund bakom ikonerna",
  area: "Område",
  name: "Namn (valfritt)",
  icon: "Ikon (valfri, ersätter kortets val)",
  entity: "Lampa eller ljusgrupp",
  temperature: "Temperatursensor",
  humidity: "Fuktsensor",
  hide_temperature: "Dölj temperatur",
  hide_humidity: "Dölj fuktighet",
};

const HELPERS = {
  entity:
    "Brytaren och detaljvyn styr den här entiteten. För flera lampor i ett rum: skapa en ljusgrupp (Inställningar → Enheter och tjänster → Hjälpare → Skapa hjälpare → Grupp → Ljusgrupp).",
  temperature: "Fylls i automatiskt när du väljer område.",
  humidity: "Fylls i automatiskt när du väljer område.",
};

const MAIN_SCHEMA = [
  { name: "title", selector: { text: {} } },
  { name: "show_header_toggle", selector: { boolean: {} } },
  { name: "show_lights_count", selector: { boolean: {} } },
  { name: "use_area_icon", selector: { boolean: {} } },
  { name: "icon_background", selector: { boolean: {} } },
];

const ROOM_SCHEMA = [
  { name: "area", selector: { area: {} } },
  { name: "name", selector: { text: {} } },
  { name: "icon", selector: { icon: {} } },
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
    this._warn = {};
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
      (rc.entity && this._hass?.states[rc.entity]?.attributes?.friendly_name) ||
      "Nytt rum"
    );
  }

  _roomData(rc) {
    const { lights, ...rest } = rc;
    return {
      ...rest,
      entity: rc.entity || lights?.[0],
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
            <div class="warn" ${this._warn[i] ? "" : "hidden"}>${esc(this._warn[i] || "")}</div>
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
          icon_background: false,
          ...this._config,
        },
        (v) => {
          for (const k of ["title", "show_header_toggle", "show_lights_count", "use_area_icon", "icon_background"]) {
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
              v = { ...v, entity: found.entity };
              this._warn[i] =
                !found.entity && found.lightCount > 1
                  ? `Området har ${found.lightCount} lampor men ingen ljusgrupp. Skapa en ljusgrupp för området och välj den här, eller välj en av lamporna.`
                  : "";
              const w = el.querySelector(".warn");
              w.textContent = this._warn[i];
              w.hidden = !this._warn[i];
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
  .warn {
    margin: 0 12px 8px; padding: 8px 12px; border-radius: 8px; font-size: 13px;
    background: rgba(var(--rgb-warning-color, 255,166,0), 0.15);
  }
  .warn[hidden] { display: none; }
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
