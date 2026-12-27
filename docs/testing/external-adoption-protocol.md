# External adoption test

**Status: not started. No participants, no results.** Sprint 35 changed nothing here except the questions.

The question: can a developer who never saw Reeprov connect an agent and block a regression with the public documentation alone?

## Who counts

Three developers who build or run software with a model or an agent, have not worked on Reeprov, and have not been shown it.

**Not independent:** the owner, coding agents, automated tests, this repository's examples, and the owner's other projects.

## Before

- [ ] The packages are published, or each participant gets the files of one `distribution` run. Write down which
- [ ] Participants know what is recorded, and that they can stop at any time
- [ ] Synthetic data only. No key, customer data or employer code in the notes
- [ ] Results carry P1, P2 and P3, not names. Ask before publishing a quote

## Task

They get one link, the [developer guide](../developer-guide.md), and these sentences:

> Install Reeprov. Record a run of an agent of your own, or a small one that you write. Make a check that it passes. Then change the agent so that it gets worse, and have Reeprov refuse it. Stop when you are done or would give up in real life.

An observer keeps time and **does not help**. If the participant is stuck for 15 minutes or asks, the observer notes it, may help, and marks every later step "with help".

## Record for each participant

| Field | P1 | P2 | P3 |
| --- | --- | --- | --- |
| Date, version, SHA-256 of the packages | | | |
| System, Node.js or Python version, files or PostgreSQL | | | |
| Experience with agents, in one line | | | |
| Minutes to a running installation | | | |
| Minutes to the first recorded run | | | |
| Minutes to the first evaluation | | | |
| Minutes to the first release decision | | | |
| Minutes to the first refused regression | | | |
| Failed installations: command and message | | | |
| Places where the documentation was missing or wrong | | | |
| Defects: what they did, what happened | | | |
| What they had to work around | | | |
| Files of Reeprov they opened that the guide does not name | | | |
| Finished without help: yes, no, up to which step | | | |
| "What did you expect that did not happen?" | | | |
| "Would you use it? What is missing?" | | | |

## Accepted when

- All three got a recorded run and a refused regression **without help** and without changing Reeprov.
- Every failed installation and every documentation gap is fixed or listed as debt.

There is no limit for the times. Three people show where things break, not how common it is, so no average is published.

If one needed help, fix the cause and repeat with **another** person. Keep the first result. Results go into this file with the date. Without them the sprint stays "external qualification pending".
