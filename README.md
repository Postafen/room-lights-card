# Room Lights Card

Ett Lovelace-kort för Home Assistant som visar en lista med **rum** i stället för enskilda lampor.

- Varje rad ser ut som ett tile-kort: ikon, rumsnamn och `20,2 °C · 40 %` (temperatur och fuktighet visas bara om de finns).
- Brytaren till höger (samma `ha-switch` som i entitetskortet) tänder/släcker **alla lampor i rummet**.
- Tryck var som helst annars på raden så öppnas detaljvyn (more-info) för rummets ljusgrupp, med ljusstyrka, färg och de enskilda lamporna.
- Ikonen får lampans färg när något är tänt.
- Valfri brytare i rubriken som styr alla rum på en gång.

## Installation via HACS

1. HACS → menyn (⋮) uppe till höger → **Anpassade arkiv** (Custom repositories).
2. Klistra in `https://github.com/Postafen/room-lights-card` och välj typ **Dashboard** (hette *Lovelace* i äldre HACS).
3. Sök efter **Room Lights Card**, installera och ladda om webbläsaren.

Manuellt: kopiera `dist/room-lights-card.js` till `config/www/` och lägg till `/local/room-lights-card.js` som resurs (typ *JavaScript-modul*).

## Konfiguration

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
```

### Alternativ för kortet

| Nyckel | Standard | Beskrivning |
|---|---|---|
| `title` | – | Rubrik |
| `show_header_toggle` | `true` | Brytare i rubriken för alla rum |
| `show_lights_count` | `false` | Lägger till t.ex. `2/3 på` på raden |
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

## Detaljvyn (tips)

Detaljvyn med ljusstyrka, färger och de enskilda lamporna längst ned är Home Assistants egen vy för en **ljusgrupp**. Skapa därför en grupp per rum:

*Inställningar → Enheter och tjänster → Hjälpare → Skapa hjälpare → Grupp → Ljusgrupp*, och lägg gruppen i rätt område.

Kortet väljer automatiskt ljusgruppen i området för detaljvyn. Finns ingen grupp öppnas den första lampan. Har rummet bara en lampa öppnas den lampan.

Sensorer som du har valt som rumstemperatur/-fuktighet under områdets inställningar (HA 2025.x) har företräde framför den första hittade sensorn.

## Licens

MIT
