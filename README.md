# Valetudo Interactive Map Card

A small Home Assistant card for robots running [Valetudo](https://valetudo.cloud). Clean rooms or zones, or send the robot to a spot, right on the map. Pinch to zoom.
It draws the room data Valetudo already publishes over MQTT, so there is no image tracing and no extra integration.
Hobby project, not affiliated with Valetudo. Tested on one robot so far (MOVA V50 Ultra, Valetudo 2026.10.0).

![The card with two rooms picked](https://raw.githubusercontent.com/Nosion/valetudo-interactive-map-card/main/docs/card.png)

## Installation

You need Valetudo connected to Home Assistant through [MQTT](https://www.home-assistant.io/integrations/mqtt/), so that your robot has a vacuum entity and a "Map data" camera there.

**With [HACS](https://hacs.xyz):**

1. In HACS, open **⋮ → Custom repositories**, add `https://github.com/Nosion/valetudo-interactive-map-card` with type **Dashboard**, and download the card. Or use this button:

   [![Open in HACS](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=Nosion&repository=valetudo-interactive-map-card&category=plugin)
2. Reload the page.

**By hand:**

1. Copy `dist/valetudo-interactive-map-card.js` to `/config/www/` on your Home Assistant.
2. Under **Settings → Dashboards → ⋮ → Resources**, add `/local/valetudo-interactive-map-card.js` as a **JavaScript module**. When you update the file later, add `?v=2` (and so on) to that address, or browsers keep the old one.
3. Reload the page.

**Then add the card to a dashboard:**

```yaml
type: custom:valetudo-interactive-map-card
vacuum: vacuum.my_robot
map: camera.my_robot_map_data   # Valetudo's "Map data" camera
topic: valetudo/MyRobot         # needed for rooms, zones and "go to"
mode: select.my_robot_mode      # optional, vacuum/mop switch
max_passes: 3                   # optional, 1 to 10; use 1 if your robot can't repeat
hide_zones: false               # optional, if your robot can't clean zones
hide_goto: false                # optional, if your robot can't go to a spot
poll_seconds: 1                 # optional, see below
colors: ["#5678a0", "#5c9187"]  # optional, one per room in turn
```

### Delayed start (optional)

Adds a **Later** button: pick rooms, then "In 1 hour", "In 2 hours" or a time. Home Assistant does the waiting, so the page can be closed. You bring the script and helpers; the card only calls and shows them:

```yaml
later:
  script: script.clean_later             # gets at (Unix time), rooms (list of ids), passes and mode
  enabled: input_boolean.clean_later     # on while a start is waiting; Cancel turns it off
  time: input_datetime.clean_later       # with date and time
  rooms: input_text.clean_later_rooms    # optional: waiting room ids, e.g. 2,4
  what: input_select.clean_later_mode    # optional: its state is shown as the job
```

The script should store what it gets and turn `enabled` on. An automation with a time trigger on `time` then turns `enabled` off and publishes the rooms to `<topic>/MapSegmentationCapability/clean/set`:

```yaml
# the script
sequence:
  - action: input_text.set_value
    target: { entity_id: input_text.clean_later_rooms }
    data: { value: "{{ rooms | join(',') }}" }
  - action: input_datetime.set_datetime
    target: { entity_id: input_datetime.clean_later }
    data: { timestamp: "{{ at }}" }
  - action: input_boolean.turn_on
    target: { entity_id: input_boolean.clean_later }

# the automation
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

## Good to know

- **The card can't tell what your robot supports.** Home Assistant accepts any MQTT message, so an unsupported command simply does nothing. The card says so if the robot hasn't reacted after 10 seconds.
- **Zooming with a mouse:** hold Ctrl while scrolling. Once zoomed in, scrolling alone is enough.
- **Live updates:** while the card is visible, administrators' browsers subscribe to `<topic>/MapData/map-data` to hear about new maps. Home Assistant doesn't allow that for other users, so for them the card looks for a new map every `poll_seconds` while the robot moves, and every 30 seconds otherwise. Valetudo itself may only have a new map every few seconds.

## Development

Needs Node 22.18 or newer. `npm install`, `npm run check`, `npm test`, `npm run build`, then `node demo/make.ts` and open `demo/index.html`.
Most tests run the card in a real browser and are skipped if there is no Chromium or Chrome; set `CHROME` if yours isn't found. All maps in this project are invented.
