# Room Lights Card

Ett Lovelace-kort för Home Assistant som visar en lista med **rum** i stället för enskilda lampor.

- Varje rad ser ut som ett tile-kort: ikon, rumsnamn och `20,2 °C · 40 %` (temperatur och fuktighet visas bara om de finns).
- Brytaren till höger (samma `ha-switch` som i entitetskortet) tänder/släcker **alla lampor i rummet**.
- Tryck var som helst annars på raden så öppnas en detaljvy för rummet: stor ljusstyrkereglage, av/på, färger och varje lampa med eget reglage. Har rummet en ljusgrupp används Home Assistants egen vy för gruppen.
- Visuell redigerare: lägg till, sortera och ta bort rum, välj område, lampor och sensorer direkt i gränssnittet.
- Ikonen får lampans färg när något är tänt.
- Valfri brytare i rubriken som styr alla rum på en gång.

## Installation via HACS

1. HACS → menyn (⋮) uppe till höger → **Anpassade arkiv** (Custom repositories).
2. Klistra in `https://github.com/Postafen/room-lights-card` och välj typ **Dashboard** (hette *Lovelace* i äldre HACS).
3. Sök efter **Room Lights Card**, installera och ladda om webbläsaren.

Manuellt: kopiera `dist/room-lights-card.js` till `config/www/` och lägg till `/local/room-lights-card.js` som resurs (typ *JavaScript-modul*).

## Konfiguration

### Visuellt

Lägg till kortet via *Lägg till kort → Room Lights Card*. I redigeraren kan du:

- trycka **Lägg till alla områden med lampor** för att få med alla rum på en gång,
- trycka **Lägg till rum** och välja ett område: lampor, ljusgrupp, temperatur- och fuktsensor fylls då i automatiskt och kan ändras,
- flytta rum upp och ned eller ta bort dem,
- välja eller dölja temperatur- och fuktsensor per rum.

Utan valda rum visas alla områden som har lampor automatiskt.

### YAML

### Helt automatiskt

Alla områden som har lampor listas, sorterade på namn. Lampor, temperatur- och fuktsensorer hittas via områdena (även via enhetens område).

```yaml
type: custom:room-lights-card
title: Rum
```

### Välj rum själv

```yaml
type: custom:room-lights-card
title: Rum
show_header_toggle: true
rooms:
  - area: kontor            # område-ID
  - area: vardagsrum
    name: Vardagsrummet           # eget namn
    humidity: false               # dölj fuktighet
  - name: Gästrum                  # utan område
    entity: light.taklampa_gastrum
    temperature: sensor.gastrum_temperatur
  - area: kok
    lights:                       # flera lampor
      - light.taklampa_kok
      - light.bankbelysning
```

### Alternativ för kortet

| Nyckel | Standard | Beskrivning |
|---|---|---|
| `title` | – | Rubrik |
| `show_header_toggle` | `true` | Brytare i rubriken för alla rum |
| `use_area_icon` | `false` | Visa områdenas ikoner i stället för lampikonen |
| `show_lights_count` | `false` | Lägger till t.ex. `2/3 på` på raden |
| `detail_view` | `auto` | `auto`, `card` (alltid kortets vy) eller `more-info` (alltid HA:s vy) |
| `exclude_areas` | `[]` | Områden (ID eller namn) som ska hoppas över i automatiskt läge |
| `rooms` | alla områden | Lista med rum (se nedan) |

### Alternativ per rum

| Nyckel | Beskrivning |
|---|---|
| `area` | Område-ID. Lampor och sensorer hittas automatiskt. |
| `name` | Visat namn (standard: områdets namn) |
| `icon` | Ikon (standard `mdi:lightbulb`) |
| `entity` | Entitet som öppnas vid tryck, normalt en ljusgrupp |
| `lights` | Lista med lampor som brytaren styr (ersätter automatiken) |
| `temperature` | Temperatursensor, eller `false` för att dölja |
| `humidity` | Fuktsensor, eller `false` för att dölja |

Ett rum kan också skrivas kort som bara område-ID: `- kontor`.

## Detaljvyn

Med `detail_view: auto` gäller:

- **Rummet har en ljusgrupp** (i området eller vald som `entity`): Home Assistants egen detaljvy för gruppen öppnas.
- **Flera lampor utan grupp**: kortets egen detaljvy öppnas, med ett stort reglage för hela rummet, av/på, färgval och alla lampor med var sitt reglage. Tryck på en lampas namn för att öppna just den lampan.
- **En lampa**: lampans egen detaljvy öppnas.

Har ett område flera sensorer väljs den första som har ett värde, så en otillgänglig sensor hoppas över. Temperatursensorer känns igen på enhetsklass eller på enheten °C/°F. Dolda sensorer och diagnostiksensorer räknas inte med.

Sensorer som du har valt som rumstemperatur/-fuktighet under områdets inställningar (HA 2025.x) har företräde framför den första hittade sensorn.

## Licens

MIT
