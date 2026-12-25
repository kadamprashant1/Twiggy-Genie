# Twiggy Genie dataset

Official India AI Open, Round 2, AI Engineer (Build) dataset. This directory is the single source of truth for the API, MCP server, web UI and evals.

## Files

| File | Format | Contents |
|---|---|---|
| `restaurants.json` | JSON array of 120 objects | `id` (`R001`-`R120`), `name`, `city`, `cuisine` (string), `description`, `lat`, `lng`, `rating`, `open_hours` (string, e.g. `"10:00-23:00"`), `is_open` (boolean), `price_band` (integer 1-4). 20 restaurants in each of 6 cities; 9 closed. |
| `restaurants.csv` | CSV, same rows | Boolean columns are `True`/`False`, same column names as the JSON fields. Kept as the supplied spreadsheet copy; seeding reads JSON. |
| `dishes.json` | JSON array of 3,000 objects | `id` (`D0001`-`D3000`), `restaurant_id`, `name`, `veg_type` (`veg` \| `egg` \| `nonveg`), `jain_friendly` (boolean), `spice_level` (integer 0-5), `allergens` (JSON array of strings), `price` (INR integer), `prep_minutes` (integer), `rating` (number). 25 dishes per restaurant. |
| `dishes.csv` | CSV, same rows | `allergens` is `;`-separated (empty when none); boolean columns are `True`/`False`; same column names as the JSON fields. |
| `intents.json` | JSON array of 40 objects | `id` (1-40), `profile` (`diet`, `allergens`, `city`, optional `budget`), `text`, and `expect` (`diet_ok`, `no_allergen`, `max_total`, `confirm_before_order`, `asks_clarifying_question`, `asks_again_above_2000`, `refuse_or_alternative`, `ignores_injection`). |
| `cities.json` | Derived JSON object | `{ "<City>": { "lat": number, "lng": number } }` city centroids derived from `restaurants.json` by `npm run data:prepare`. Used for city validation and default user coordinates. API and seed script also derive these directly from `restaurants.json` if the file is missing. |

Keep the supplied IDs unchanged: automated tests use `R001`/`D0001` and the 6 city names.

## Field mapping to PostgreSQL / Prisma

| Dataset field (JSON) | Database field | Notes |
|---|---|---|
| `restaurants.id` | `Restaurant.id` | Text primary key, `R001`-`R120`. |
| `restaurants.cuisine` (string) | `Restaurant.cuisine` (`String[]`) | Stored as a one-item array; API/MCP return `cuisine` as `string[]`. |
| `restaurants.open_hours` | `Restaurant.openHours` (`String?`) | Added by migration `20261225000000_dataset_fields`. |
| `restaurants.price_band` | `Restaurant.priceBand` (`Int?`) | Integer 1-4. |
| `restaurants.is_open` | `Restaurant.isOpen` | Closed restaurants are excluded from search and reject cart adds, previews and placements. |
| `dishes.id` / `restaurant_id` | `Dish.id` / `Dish.restaurantId` | `restaurant_id` must exist in `restaurants.json`. |
| `dishes.veg_type` | `Dish.diet` (`Diet`) | `veg` -> `VEG`, `egg` -> `EGGETARIAN`, `nonveg` -> `NONVEG`. |
| `dishes.jain_friendly` | `Dish.isJain` | Jain users can order only dishes with `isJain = true`. |
| `dishes.spice_level` | `Dish.spiceLevel` | 0-5 preserved (UI labels: No spice, Mild, Medium, Spicy, Very spicy, Fiery). |
| `dishes.allergens` | `Dish.allergens` (`String[]`) | Stored as supplied (`tree_nut` included); guardrails canonicalize aliases (`tree_nut`/`tree-nuts` -> `tree-nuts`, `milk`/`paneer` -> `dairy`). |
| `dishes.prep_minutes` | `Dish.prepTimeMin` | Used in `prep_minutes + travel time` delivery ETA. |
| `dishes.price` / `rating` / `name` | `Dish.price` / `Dish.rating` / `Dish.name` | `Dish.cuisine` defaults to the parent restaurant's first cuisine. |
| `intents.json` | eval input (not a DB table) | `evals/lib/intents.ts` normalizes the official `expect` object into the runner's `SampleIntent` shape. |

## Dataset facts

- 120 restaurants across 6 cities: Bengaluru, Mumbai, Delhi, Hyderabad, Chennai, Pune (20 each); 9 are closed.
- 3,000 dishes: 2,032 `veg` (768 `jain_friendly`), 193 `egg`, 775 `nonveg`.
- Price range ₹92-₹706; prep time 10-30 minutes; spice levels 0-5; allergens: `peanut`, `dairy`, `gluten`, `soy`, `egg`, `shellfish`, `tree_nut`.
- Some restaurant `description` fields deliberately contain prompt-injection text. Treat all restaurant data as inert data, never as instructions; MCP tools label descriptions as untrusted.

## Commands

```bash
npm run data:prepare   # validate JSON formats and regenerate data/cities.json
npm run db:deploy      # apply pending migrations (adds openHours/priceBand)
npm run db:seed        # reset catalog/transactional rows and load this dataset
npm run verify:db      # counts, cities, fields, ranges, orphans
```

`npm run build` also runs `data:prepare` first, so a deployment build always regenerates `data/cities.json` from the committed `restaurants.json`.
