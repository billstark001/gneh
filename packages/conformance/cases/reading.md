# Reading boundaries and navigation intents

## Pausing and resuming

### Inkdown only evaluates reached effects

```inkdown
:: Start [start]
A
~>
@do $x += 1
B
```

```json
{ "state": { "x": 0 }, "expect": { "state": { "x": 0 } } }
```

```text
A
```

----

### Karlowe resumes inside a hook

```karlowe
:: Start [start] {"flow":{"projection":"current"}}
(if: true)[A~>(set: $x to 2)B$x]
```

```json
{ "state": { "x": 0 }, "steps": [{ "advance": true }], "expect": { "state": { "x": 2 } } }
```

```text
B2
```

----

### Sugarcast restores a reading boundary in a loop

```sugarcast
:: Start [start] {"flow":{"projection":"current"}}
<<for _item of $items>>_item~><</for>>
```

```json
{
  "state": { "items": ["a", "b", "c"] },
  "steps": [{ "advance": true }, { "save": "b" }, { "advance": true }, { "load": "b" }]
}
```

```text
b
```

----

### Inkdown joins adjacent paragraphs and continues to the next automatic boundary

```inkdown
:: Start [start] {"flow":{"segmentation":"paragraph"}}
First
~+
Second

Third
```

```text
FirstSecond
```

## Browsing and deciding

### A reference preserves the reading position

```inkdown
:: Start [start] {"flow":{"projection":"current"}}
A~>B[[? Glossary]]~>C
:: Glossary
Term
```

```json
{ "steps": [{ "advance": true }, { "activate": "Glossary" }, { "back": true }], "expect": { "current": "Start" } }
```

```text
BGlossary
```

----

### A decision overrides the default in Karlowe

```karlowe
:: Start [start] {"navigation":{"defaultIntent":"reference"}}
[[! Choose -> End]]
:: End
Done
```

```json
{ "steps": [{ "activate": "Choose" }], "expect": { "current": "End", "canUndo": true } }
```

```text
Done
```

----

### A Sugarcast decision commits its action and navigation together

```sugarcast
:: Start [start] {"navigation":{"defaultIntent":"reference"}}
<<link "Go" "End">><<set $count += 1>><</link>>
:: End
Done
```

```json
{ "state": { "count": 0 }, "steps": [{ "activate": "Go" }, { "undo": true }], "expect": { "current": "Start", "state": { "count": 0 } } }
```

```text
Go
```
