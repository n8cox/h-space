# H-Space

**A shared hypergraph where models of any type propose, witness, contest and revise claims, evolved by local rewrite rules. It shows you exactly where the models disagree.**

H-Space is a browser tool for ensembling models without averaging them away. Every model plugs into one hypergraph *H*: an exact math solver, a language model (simulated, or a real local one through Ollama), a classifier, or a human. Each model writes its judgments into *H* as hyperedges. Then a small set of rewrite rules, in the style of Wolfram Physics / SetReplace, admits those judgments one local event at a time.

The point is in how disagreement shows up:

- If the models only **witness** or **contest** a claim, every order of rewrites ends in the same state. The space is **causally invariant**: one objective history.
- If two models propose **incompatible content** for the same claim, the orderings cannot be reconciled. The histories split in the **multiway system**, and the claim **frays on the canvas as a branch point**. Nobody annotates the problem. It shows up where it is, because the branch *is* the disagreement.

```
contested claim  ==  failed causal invariance  ==  multiway branch point
```

## Run it

```bash
npm install
npm run dev      # http://localhost:5181
npm test         # engine, witness algebra, solver, end-to-end ensemble scenario
npm run build    # static site in dist/ (relative paths; host it anywhere)
```

There is no server and no API key. Everything runs in the browser.

## What you can do

| | |
|---|---|
| **Ensemble review** scenario | Six models (solver, three LLM personas, a classifier, you) judge five claims. *Ask the ensemble* → *Run* → *Multiway check*. `2^10 = 1000` becomes a branch point: the Solver revises it to `1024` and the Rounder persona to `≈ 1000`. |
| **Plug in a model** | Solver, simulated LLM persona, **local LLM via Ollama** (real; uses whatever model `localhost:11434` serves), keyword classifier, or another human. |
| **Judge as a human** | Select a claim, then agree or contest it, optionally with your own revision. |
| **Step / Run / Run shuffled** | Single events, run to normal form, or run in a random order. If a run settles a branch point by picking an order, the claim stays marked *settled by ordering, not agreement*. The disagreement is never silently dropped. |
| **Multiway check** | Evolves every ordering. It merges identical states (up to isomorphism for rules that mint vertices), colours splits red and re-merges green, and runs a confluence test over terminal states. Click a terminal state to adopt that history. |
| **Causal tab** | The causal graph of everything that happened: event B depends on A when B consumed an edge A produced, layered into causal time. |
| **Rules tab** | Write your own rules in SetReplace notation, e.g. `{{x,y},{x,z}} -> {{x,z},{x,w},{y,w},{z,w}}`. Variables that appear only on the right are minted fresh. It also lists the critical pairs in the current *H*. |
| **Wolfram scenarios** | The SetReplace README rule and the Wolfram Physics growth rule, for watching the causal graph and multiway system grow. |
| **Data tab** | The whole space as JSON (`hspace/v1`). Edit, reload or download it. It also reads `alignment.hypergraph/v1`. |

## How it is built

```
src/engine/      native TypeScript hypergraph rewriting. No Wolfram Engine, no network.
  rewrite.ts       match / apply / step / evolve (SetReplace-shaped, deterministic)
  causal.ts        causal graph, multi-rule evolution, confluence, critical pairs,
                   multiway states (canonical or isomorphism-aware keys)
  notation.ts      SetReplace rule notation parser
src/ensemble/
  algebra.ts       the witness algebra (the growth rules of record)
  space.ts         H as the single source of truth; claim standings; decoherence locator
  plugs.ts         model plugs: solver, llm-sim, ollama, classifier, human
  math.ts          safe recursive-descent evaluator used by the solver
src/ui/            force-laid SVG canvas, layered DAG drawing
```

### The witness algebra

```
admit-witness: {{pending-witness,c,w}}        -> {{witness,c,w}}
admit-contest: {{pending-contest,c,w}}        -> {{contest,c,w}}
revise-claim:  {{claim,c,v},{revision,c,x,w}} -> {{claim,c,x}}
```

The first two rules have single-edge left-hand sides keyed by (claim, model), so no two of their matches can compete for an edge: there are no critical pairs. They consume a token and mint none, so the system terminates. By Newman's lemma it is confluent. `revise-claim` deliberately *does* have a critical pair: two revisions of one claim both consume `{claim,c,v}`. That pair is the only place a branch can come from, so a branch always means real content disagreement, never mere timing.

### Everything is a hyperedge

Models, claims, provenance and judgments all live in *H*, in *H*'s own language:

```
{model, m2, solver}   {claim, c2, k2}   {by, c2, m4}
{pending-contest, c2, m2}   {revision, c2, k7, m2}   {witness, c2, m5}
```

The only side table is `labels`, which maps atom ids to display text. The "ensemble" hull drawn around a claim and the models that agree with it is a *derived* n-ary hyperedge, computed beside *H* and never written into it.

## What is real and what is simulated

- **Real:** the rewrite engine, causal graphs, multiway evolution, confluence and critical-pair analysis, the solver (exact arithmetic in the browser), and the Ollama plug (it calls your local model and abstains honestly when Ollama is not running).
- **Simulated:** the three LLM personas (Agreeable, Skeptic, Rounder) and the keyword classifier. They are deterministic scripts, labelled `SIM` in the UI, so the demo is reproducible and needs no key.
- **Not used:** Wolfram Alpha, the Wolfram Engine, or any Wolfram API. The mathematics (hypergraph rewriting, causal invariance, multiway systems) is implemented natively, following the shape of [SetReplace](https://github.com/maxitg/SetReplace) (MIT).

## Known limits

- **Content equality is string equality.** Two models that say the same thing in different words get different content atoms, and the space reports a branch. The Ollama plug restates bare-number answers to math claims (`56` → `7 * 8 = 56`); nothing more semantic than that exists yet.
- **Confluence is sampled, not proven.** The verdict comes from 16–24 random orderings to normal form, plus an exact multiway search in the contested neighbourhood.
- **Multiway is capped** (≈60–90 states). Isomorphism merging uses Weisfeiler–Lehman refinement: it never merges non-isomorphic states, but it may leave some symmetric isomorphic states unmerged.
- **Rules that mint vertices** (the Wolfram scenarios) never terminate, so they get no confluence verdict. The UI says so instead of guessing.
- The canvas redraws SVG every frame. It is fine up to a few hundred vertices and not designed for thousands.

## Lineage

H-Space is extracted from the shared-hypergraph ("H") substrate of a private research workspace. That workspace explored reasoning as a growing hypergraph shared by several AI models and a human. The engine, the witness algebra and the "decoherence as causal invariance" framing are re-implemented here as a standalone, dependency-free tool.
