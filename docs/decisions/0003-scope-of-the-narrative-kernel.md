# 0003: Keep the narrative kernel small and extensible

Status: accepted

## Context

Authors should be able to build rich interactive works in gneh and keep them maintainable as they grow. A feature in another story format is useful evidence of something authors want to do. Its spelling, implementation and frequency in an imported work tell us little about where that capability belongs in gneh.

For example, an author might want to vary a greeting on a return visit. A game, a reference work and a story with multiple endings may each count visits differently. The engine needs to make the relevant events observable at the right time. The meaning of a visit can remain a choice of the work.

## Decision

**Judge completeness by the stories authors can build through supported public interfaces.** A useful test is whether an independent author can implement, combine, test and maintain a feature without probing private state, guessing execution order or reproducing the runtime.

Start with the desired behavior and try the smallest existing mechanism that can express it. [Explicit composition](0001-explicit-story-imports.md) lets applications reuse ordinary JavaScript, npm packages, authored callables and components. Common solutions that are difficult to get right can be offered as optional, replaceable libraries with good defaults. An author should be able to adopt those defaults without giving the runtime ownership of the application.

When a public interface falls short, identify the smallest general guarantee that is missing.

| Boundary | What justifies a change |
| --- | --- |
| Runtime | An extension needs an execution fact, lifecycle or transactional guarantee that only the engine can reliably supply. |
| Shared IR | The engine must understand a new kind of story behavior to execute or restore it consistently across frontends, interpreted stories and generated modules. |
| Authoring language | A construct expresses structure, scope or evaluation order, or gives a particularly clear or frequently needed operation a substantial usability benefit. |

These decisions are independent. A runtime capability can be useful without a new IR node. A frontend can express a familiar idiom through existing IR. Each new construct carries a cost in diagnostics, tooling, documentation and long-term semantics.

Keep the story's observable behavior independent of a particular renderer. The application chooses host capabilities, presentation and external services. Make the boundary explicit when an operation depends on them. State what happens during re-evaluation, failed actions, navigation, restoration and disposal wherever those events affect the result. Distinguish changes the engine can roll back from effects already visible outside it.

## Compatibility and evidence

Karlowe and Sugarcast are gneh languages with documented portable profiles. Familiar syntax helps authors transfer their knowledge. Exact emulation of another engine, its private APIs and its quirks is outside the goal. A documented difference in value semantics can be intentional. A supported control that cannot display its own saved value is a consistency problem even if no other engine is involved.

Use real works to discover requirements and stress scale. A passage acceptance count measures a particular import profile. It cannot establish playability, semantic fidelity or the maturity of the toolkit. Prefer evidence from complete authoring tasks, observable interaction sequences, recovery after failures and maintenance of large works. When proposing a kernel change, include a small example showing where existing public mechanisms lose information or require the author to duplicate engine behavior.
