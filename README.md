# doimus-aprica

Aprica waste collection calendar — countdown sensors for each waste type (organico, plastica, vetro/metallo, indifferenziato, carta/cartone).

## Setup

Aprica identifies your collection area by a numeric Geo-Civic ID (`geociv`).
Look up your address on the [Aprica waste-collection page](https://www.apricaspa.it/it/bergamo/servizi/raccolta-differenziata),
then install the plugin on the hub and enter that `geociv` in the plugin settings.

## Config

| Field | Type | Default | Description |
|---|---|---|---|
| `geociv` | integer | — | Your address geo-civic ID (required) |
| `pollInterval` | int | 60 | Poll interval in minutes |
| `timezone` | string | `Europe/Rome` | IANA timezone of your collection area. Aprica dates are midnight local, so this keeps `days_until` (today/tomorrow) correct |

## Devices

Registers one sensor per waste type. Device name is `Rifiuti — <desc>`; the short type label is exposed via the `collection_type` state key so clients don't need to parse the name.

| Sensor | Capabilities |
|---|---|
| `Rifiuti — Raccolta organico` | `next_collection` (epoch ms), `days_until` (int, 0=today 1=tomorrow), `collection_timezone` (IANA), `collection_type` (short label), `collection_note` (string) |
| `Rifiuti — Raccolta plastica` | same as above |
| `Rifiuti — Raccolta vetro e metallo` | same as above |
| `Rifiuti — Raccolta indifferenziato` | same as above |
| `Rifiuti — Raccolta carta e cartone` | same as above |

## License

MIT — see [LICENSE.md](./LICENSE.md).