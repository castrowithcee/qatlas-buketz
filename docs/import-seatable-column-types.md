# SeaTable column types in Qatlas One

How each SeaTable column, its values, persons and files are written into the file. Read [Build the file](import-seatable.md#3-build-the-file)
in [Moving a SeaTable base to Qatlas One](import-seatable.md) first.

**"As text"** below means: a string, number or boolean written as it is; of a list every item as text, joined with
`, `; of an object its `display_value`, else its `name`, else its compact JSON.

## Column types

Where Qatlas One has no such type, `type` is the SeaTable type: the import keeps the values as text and names the type
in the description of the field.

| SeaTable `type`                       | `type`                          | Value and further properties                                                                                                                                         |
| ------------------------------------- | ------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `text`, `email`, `url`                | `text`, `email`, `url`          | the string                                                                                                                                                           |
| `long-text`                           | `long_text`                     | the string, Markdown stays as it is                                                                                                                                  |
| `number`                              | `number`                        | the number, `format` see below                                                                                                                                       |
| `checkbox`                            | `checkbox`                      | the boolean                                                                                                                                                          |
| `rate`                                | `number`                        | the number                                                                                                                                                           |
| `date`, `data.format` without `HH:mm` | `date`                          | the first 10 characters (`YYYY-MM-DD`). Anything that does not start like that: as it is                                                                             |
| `date`, `data.format` with `HH:mm`    | `date_time`                     | the string as returned                                                                                                                                               |
| `duration`                            | `duration`                      | seconds as `h:mm` or `h:mm:ss`, see below                                                                                                                            |
| `single-select`, `multiple-select`    | `single_select`, `multi_select` | option id, or a list of them; `options` see below                                                                                                                    |
| `collaborator`                        | `person` or `collaborator`      | see Persons                                                                                                                                                          |
| `creator`, `last-modifier`            | `created_by`, `updated_by`      | none                                                                                                                                                                 |
| `ctime`, `mtime`                      | `created_at`, `updated_at`      | none                                                                                                                                                                 |
| `file`, `image`                       | `file`                          | list of file ids, see Files                                                                                                                                          |
| `link`                                | `link`                          | list of row ids from `query-links`, see [Links](import-seatable.md#links)                                                                                            |
| `link-formula`                        | `lookup` or `link-formula`      | see Link formulas                                                                                                                                                    |
| `formula`                             | `number` or `text`              | `number` when `data.result_type` is `number`. `formula` = `data.formula`. The result as returned (of a list, each item as text); error strings such as `#VALUE!` too |
| `auto-number`                         | `auto-number`                   | the string                                                                                                                                                           |
| `geolocation`                         | `geolocation`                   | `{lat, lng}` as `lat, lng`; `{country_region}` as its value; other shapes as text                                                                                    |
| `digital-sign`                        | `digital-sign`                  | name of `username`, `sign_time`, `sign_image_url` (resolved like a file address), those that are there, joined with `, `                                             |
| `button`                              | left out                        | no field, no values                                                                                                                                                  |
| any other                             | that type                       | as text                                                                                                                                                              |

If a value does not have the shape described here, do not guess: write it as text and name the column in your report.

**Number format** (`data.format`): `dollar`, `euro`, `yuan` become `{"kind": "currency", "currency": …}` with
`USD`, `EUR`, `CNY`. For `custom_currency` take `data.currency_symbol`: `€`, `$`, `£`, `¥` become `EUR`, `USD`,
`GBP`, `CNY`, three capital letters are the code itself; anything else is a plain number, and you report the symbol.
`percent` becomes `{"kind": "percent"}`. Every other format has no `format`. Precision and separators are not
carried over.

**Percent values.** SeaTable documents for its function `text()` that a percentage keeps the absolute value: `0.5`
is 50 %. Qatlas One stores the number it shows, so write `value * 100`, rounded to 10 decimals. The documentation does
not say this for the API value of a cell: ask the user what one cell shows. If it shows the number that the API
returns, do not multiply.

**Duration.** With `s` seconds: hours `floor(|s| / 3600)`, then minutes and seconds with two digits, `-` in front
when negative. Leave the seconds out when `data.duration_format` is `h:mm` and they are 0.

**Options.** `options` = `data.options` in their order, `id` (as a string), `name`, `color`. A cell holds the name
of the option: write the id of the first option with that name, or the value itself when it is an id. A value that
is neither stays, and the preview reports it as `unknown_option`.

**Colors** follow from the hex value `#RRGGBB` of the option alone. Leave `color` out without such a value. With
`max` and `min` of the three parts: `gray` when `max` is 0 or `(max - min) / max < 0.2`, else by the hue in degrees
(as in HSV): below 15 or from 345 `red`, below 45 `orange`, below 70 `yellow`, below 160 `green`, below 195 `teal`,
below 255 `blue`, below 290 `purple`, else `pink`.

## Persons

A `collaborator` cell is a list. If no row of the column has more than one person, the field is `person` and the
value the person id. Otherwise the whole column is `collaborator` and the value the names joined with `, `, because
a person field of Qatlas One takes one.

`persons` = `{ "id": email, "name": name }` for every id that a `person` value, `createdBy` or `updatedBy` names,
sorted by id. Where a name is needed and `user_list` does not hold the id, the name is the id.

## Files

Every item of a `file` or `image` cell is one entry of `files`, in the order of the columns and rows:
`{ "id": "{row _id}.{column key}.{index from 0}", "name", "size", "address" }`. An item is an object (`name`,
`size`, `url`) or a URL string; its name is then the last part of the path, percent-decoded. `address` is the URL
resolved against `https://{server}`; leave it out when that is no `http(s)` address, and `size` when there is none.
A file of JSON alone brings no contents: Qatlas One keeps the name and the address as text, and the address needs a
SeaTable login.

**With the contents.** When the user wants them and you can download them, upload a ZIP instead of the JSON file,
with the document as `base.json` and each content at `files/…`. Then `base.json` has `"folders": []` at its top,
which says that the archive brings files, and each entry of `files` has its `path` in the ZIP, its `size` and its
`sha256` (hexadecimal, lowercase) of exactly these bytes. A file that an entry names has no `folderId`. Put
nothing else below `files/`, and leave `path` out for a content you could not download. At most 100 MiB for the
ZIP, 10,000 entries in it and 64 MiB per file. The schema of the request body (see [above](import-seatable.md#3-build-the-file)) is what counts.

## Links

A link column names two tables, `data.table_id` and `data.other_table_id`. The linked table is the one of the two
that is not the table of the column; when both are this table, it links to itself.

```json
{
  "kind": "entry",
  "multiple": true,
  "table": "<linked table>",
  "otherSide": "<key or null>"
}
```

`multiple` is `data.is_multiple`, `true` when it is missing. `otherSide` is the `key` of another `link` column of
the linked table with the same `data.link_id`, else `null`. Read the values of both sides.

## Link formulas

A `link-formula` column becomes `{"type": "lookup", "lookup": {"link", "aggregation", "field"}}` when
`data.link_column_key` is a link column of the table, `data.include_condition` is not true,
`data.level2_linked_table_column_key` is empty, and one of these holds. `target` is
`data.column_key_in_linked_record` and has to be the key of a column of the linked table that is not a `button`.

| `data.formula`                                                                         | `aggregation` | `field`  |
| -------------------------------------------------------------------------------------- | ------------- | -------- |
| `count_links`                                                                          | `count`       | `null`   |
| `lookup` with a `target`                                                               | `list`        | `target` |
| `rollup` with a `target` and `data.summary_method` of `sum`, `average`, `min` or `max` | the same word | `target` |

The documentation shows the stored settings of a link formula only by one example (`findmax`), and `summary_method`
only for creating a column. So look at `data` of the answer: when the properties named above are not there, do not
derive them from others. Every other case is `type` = `link-formula`, `sourceType` =
`link-formula ({data.formula})`, and the value as text. Report each. A list of 50 values may be cut: report it.

The value of a `lookup` field is the value of the cell, a list as a list of its items as text. Qatlas One computes the
lookup itself and keeps the values only if it cannot (notice `lookup_as_text`).
