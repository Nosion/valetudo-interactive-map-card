# Valetudo Interactive Map Card

A fast Home Assistant card for robots running [Valetudo](https://valetudo.cloud): clean rooms or zones, or send the robot to a spot, right on the map.

Hobby project, not affiliated with Valetudo. Tested on one robot so far (MOVA V50 Ultra, Valetudo 2026.10.0).

<img src="https://raw.githubusercontent.com/Nosion/valetudo-interactive-map-card/main/docs/card.png" alt="The card with two rooms picked" width="300">

## Installation

Valetudo must be connected to Home Assistant through [MQTT](https://www.home-assistant.io/integrations/mqtt/).

**[HACS](https://hacs.xyz):** open **⋮ → Custom repositories**, add this repository's address with type **Dashboard**, and download the card.

[![Open in HACS](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=Nosion&repository=valetudo-interactive-map-card&category=plugin)

**By hand:** copy `dist/valetudo-interactive-map-card.js` to `/config/www/` and add `/local/valetudo-interactive-map-card.js` as a JavaScript module under **Settings → Dashboards → ⋮ → Resources**.

## Configuration

```yaml
type: custom:valetudo-interactive-map-card
vacuum: vacuum.my_robot
map: camera.my_robot_map_data   # Valetudo's "Map data" camera
topic: valetudo/MyRobot         # needed for rooms, zones and "go to"
# Optional:
mode: select.my_robot_mode      # vacuum/mop switch
max_passes: 3                   # 1 to 10; use 1 if your robot can't repeat
hide_zones: false               # if your robot can't clean zones
hide_goto: false                # if your robot can't go to a spot
poll_seconds: 1                 # how often non-admins look for a new map while the robot moves
colors: ["#5678a0", "#5c9187"]  # one per room in turn
```

The card can't tell what your robot supports: an unsupported command simply does nothing. To zoom with a mouse, hold Ctrl while scrolling.

### Delayed start (optional)

Adds a **Later** button. Home Assistant does the waiting, using a script, an automation and helpers that you create:

```yaml
later:
  script: script.clean_later             # gets at (Unix time), rooms (list of ids), passes and mode
  enabled: input_boolean.clean_later     # on while a start is waiting; Cancel turns it off
  time: input_datetime.clean_later       # with date and time; the card uses your device's time zone
  rooms: input_text.clean_later_rooms    # optional, waiting room ids, e.g. 2,4
  what: input_select.clean_later_mode    # optional, its state is shown as the job
```

<details>
<summary>Example script and automation</summary>

```yaml
# Script
sequence:
  - action: input_text.set_value
    target: { entity_id: input_text.clean_later_rooms }
    data: { value: "{{ rooms | join(',') }}" }
  - action: input_datetime.set_datetime
    target: { entity_id: input_datetime.clean_later }
    data: { timestamp: "{{ at }}" }
  - action: input_boolean.turn_on
    target: { entity_id: input_boolean.clean_later }

# Automation
triggers:
  - trigger: time
    at: input_datetime.clean_later
conditions:
  - condition: state
    entity_id: input_boolean.clean_later
    state: "on"
actions:
  - action: input_boolean.turn_off
    target: { entity_id: input_boolean.clean_later }
  - action: mqtt.publish
    data:
      topic: valetudo/MyRobot/MapSegmentationCapability/clean/set
      payload: >-
        {{ {'segment_ids': states('input_text.clean_later_rooms').split(','), 'iterations': 1, 'customOrder': true} | to_json }}
```

This example ignores passes and mode.

</details>

## Development

Node 22.18 or newer: `npm install`, `npm run check`, `npm test`, `npm run build`. The browser tests need Chromium or Chrome. For a demo page, run `node demo/make.ts` and open `demo/index.html`.
