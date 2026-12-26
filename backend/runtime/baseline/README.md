# Scanner Production Baselines

This directory stores immutable Scanner production baseline manifests used by Simulation.

A manifest identifies the exact Scanner production source state and policy contract used by a Simulation run. Existing manifests must not be edited or overwritten. When Production Scanner behavior changes, increment the Scanner version, pass regression tests, and freeze a new manifest.

Research-only rules such as B.2.6 Overextension and the rejected B.2.7 Volume-Low Guard are not part of the production baseline.

The 0.21.3.9-news-retired manifest pins the source at 8e8e6ce9 after
edd2fd2f removed three unused news settings. The scanner, policy and risk
logic are unchanged. The original 0.21.3.9 manifest and its simulation IDs
remain immutable. New simulations use the new ID. Do not relabel old results.
