# Review leftovers (done)

The four findings of the December 2026 review that no batch took.

## 1. Performance on large models

Measured first, on a 2,576-unit project (2,997 tree nodes):

| | measured | change |
|---|---|---|
| Explorer filter, one letter typed | 81 ms: 2,700 rows drawn | the first 400 rows and "N more. Keep typing"; one redraw once the keys pause (40 ms) |
| Which diagram object a problem is on | 10 ms per problem on the largest page (975 objects), three times per redraw | an index of the ids inside each object, built once per drawing of the document |
| A preview's layout and snippets | 18 to 47 ms for 9, one after the other | each level asked for at once (8 ms) |

None of these was slow at this size. The first two grow with the model and with the number of
findings, which is why they were changed anyway.

## 2. `project.mjs` no longer ends the process on import

A missing project or a mistyped option throws an error marked `usage`. The launchers in `bin/`
print it in one line and exit 2, as before. A test imports the file with a bad project and
catches the error.

## 3. The router is a table

`server.mjs`: one line per route, `[method, path, handler]`, with a handler returning what to
send. Who may ask at all (foreign origins, unpaired devices, the feedback token) is checked once,
before the table. Checked against the old router: 72 requests (every route, good and bad input)
answered with the same status, content type and body.

## 4. Panels keep their place when redrawn

The pollers already redraw only when something changed. What a redraw still lost was position:
the Problems panel now keeps its scroll for the same document (`rebuild`), and the Problems and
Flags boxes in Properties are replaced where they stand instead of being moved to the end.
