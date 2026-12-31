# Adding a goal

Work the goal out in a Claude chat, then say **"add it to the website"**. Claude writes the goal as a card and saves it to Supabase. The page draws whatever goals are saved, so no code changes and nothing needs publishing.

Each card is one goal with its own sessions and subgoals. Adding or changing one never touches another.

## A goal card

```json
{
  "id": "reading",
  "name": "Read more",
  "mode": "pieces",
  "tasks": [
    {"id": "read", "name": "Reading session, 20 min", "pts": 2, "per": 5}
  ],
  "subgoals": [
    {
      "id": "reading-1",
      "title": "Finish the first book",
      "due": "2027-01-31",
      "pieces": ["Pick the book", "Read to the halfway point", "Finish it"]
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `id` | A short name that never changes. It ties the goal to its history |
| `name` | The title on the page. Change it any time with **edit** beside the goal |
| `mode` | `pieces`: a project with subgoals to tick off. `streak`: a habit, with a weekly streak and no points. It can't change later |
| `streak` | Optional, for `streak` goals. `"daily"` counts days instead of weeks: each day with a session adds 1. With 6 sessions a week, one day off a week (Monday to Sunday) neither adds nor breaks it, and a second one ends it |
| `tasks` | The sessions to log. `pts` is the points for each (only used by `pieces` goals), `per` is how many times a week. Add `"daily": true` for at most once a day |
| `subgoals` | For `pieces` goals. Each needs an `id` that no other goal uses, a `title` and a `due` date |
| `order` | Optional. The goal's place on the page. New goals go last |

## Quarters and short-term goals

- The page follows calendar quarters: Q1 is January to March, Q2 is April to June, and so on. It moves to the next quarter by itself. Subgoals are listed under the quarter of their `due` date, so planning ahead only takes a later date.
- Streaks, levels and points carry over from one quarter to the next.
- Short-term goals are separate one-off goals. They never belong to a main goal: steps of a main goal are its subgoals.

## Rules for Claude

Save a card with the Supabase connector, on the `goal-tracker` project:

```sql
select private.put_goal($card$ { ...the card... } $card$::jsonb);
```

- Show the person the goal in plain words and get a yes before saving a new one.
- To change a goal, send only its `id` and the parts that change. Before changing a saved goal, copy `public.entries` to the project's files.
- Read the goal back from `public.entries` afterwards and compare it with the card.
- Titles that are already saved stay as they are, since the person may have changed them on the page. Add `"rename": true` only when they ask for a new title.
- Progress is always kept: finished pieces keep their dates, and a session left off the card is hidden, not deleted.
- Never delete an entry unless the person asks for that exact deletion.
- `weight` and `sleep` goals have their own charts in `app.js`, so only one of each exists. Their saved goals can still be changed with a card.
