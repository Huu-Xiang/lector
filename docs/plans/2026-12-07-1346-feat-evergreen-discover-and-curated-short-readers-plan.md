---
artifact_contract: ce-unified-plan/v1
product_contract_source: ce-brainstorm
title: "Evergreen Discover Retention, Lazy Summaries & Curated Short-Article Library Volumes"
type: feat
date: 2026-12-07
status: active
---

# Evergreen Discover Retention, Lazy Summaries & Curated Short-Article Library Volumes

## Goal Capsule

- **Objective**: Retain evergreen Discover articles (`travel`, `science`) without triggering unbounded LLM summary costs, unlock Chinese (`zh`) Discover articles, and introduce a repeatable semi-automated curation pipeline that packages vetted A2/B1 English and French evergreen short articles into built-in Library volumes.
- **Primary Actors**:
  - A2/B1 English and French learners intimidated by full-length novels who need bite-sized, finishable graded short-article books.
  - Active Discover readers browsing fresh news and deeper evergreen travel/science articles across `en`, `fr`, and `zh`.
- **In Scope**:
  - Per-interest retention caps in `reading_feed`: `news` = 60, `travel` = 300, `science` = 300.
  - Discover Articles pagination ("Load more" / bounded page size) + visible-only lazy AI summary fetching so larger pools do not trigger bulk LLM calls.
  - Enable the existing `zh` Discover Articles tab (`news` + `travel`, matching existing ingested sources).
  - Semi-automated static curation script that compiles vetted evergreen short articles (15–20 per volume) from the live/exported feed into standard built-in library packs (`languages/<lang>/content/library/<slug>/manifest.json` + `NN.md`) with full author/source/CC license attribution.
  - First curated batch of A2/B1 English and French evergreen short-article volumes built from the existing production `reading_feed` pool (or clean vetted MediaWiki extracts) and added to the built-in library.
- **Out of Scope**:
  - Automated popularity/completion-rate promotion or dynamic runtime book generation.
  - Adding new scrapers (`es`/`ko` Discover feeds or a new `zh` science source).
  - Redesigning Library cards or adding a new top-level navigation tab.
  - Pre-warming TTS audio for ephemeral Discover feed articles.

## Summary

目前「发现」页把新闻、旅行、科普统一按每类 30 篇裁切，导致常青游记与科普短文被频繁删除；同时书库缺少面向 A2/B1 新手的轻量短文合集。本次将 Discover 升级为分池保留（新闻 60、旅行/科普各 300）+ 分页与仅可见页懒加载母语简介 + 放开中文发现页；并建立半自动静态编册脚本，将优质常青短文按难度打包成 15–20 篇一册的内置短文集，首批落地英语与法语 A2/B1 合集。

## Product Contract & Requirements

1. **R1 — Per-Interest Feed Retention Caps**:
   - `pruneReadingFeed` retains up to **60** articles for `news` and up to **300** articles each for `travel` and `science` per language.
   - Existing user collections referencing pruned articles continue to keep their cached `reading_feed_summary` rows intact.
2. **R2 — Paginated Discover Articles & Visible-Only Lazy Summaries**:
   - Discover Articles displays a bounded page of articles at a time (e.g., 24 per page with a "Load more" control, resetting cleanly when search/level/topic filters change).
   - `useArticleDescriptions` ONLY requests `POST /api/reading-feed/describe` for currently visible (rendered) article IDs, never for the entire 660-article pool on mount.
3. **R3 — Unlock Chinese (`zh`) Discover Articles**:
   - `hasReadingFeed('zh')` returns `true` so Chinese learners see the Discover Articles tab with the existing `news` and `travel` sources.
4. **R4 — Semi-Automated Static Curated Short-Article Volumes**:
   - Provide a reusable CLI script (`scripts/curate-short-readers.py` or `.mjs`) that reads evergreen `travel`/`science` articles (from a SQLite `reading_feed` DB or JSON export), filters by language (`en`, `fr`), target CEFR band (`A2`/`B1`), word-count bounds, and quality checks, deduplicates against existing volumes, and emits standard `languages/<lang>/content/library/<slug>/` packs (`manifest.json` with `category: "reader"` or `"stories"`, `NN.md` lessons preserving author/source/CC license attribution).
   - Generate and ship the initial curated A2/B1 English & French short-article volumes (at least 1 English and 1 French graded volume of 15–20 vetted evergreen articles sourced from production `reading_feed`), with covers/metadata compatible with existing library catalog tests.
5. **R5 — Verification & Safety**:
   - Backend unit tests for per-interest pruning limits (`news: 60`, `travel: 300`, `science: 300`).
   - Frontend unit tests for `hasReadingFeed('zh')`, pagination / "Load more", and visible-only description fetching (proving non-visible articles do NOT trigger `/api/reading-feed/describe`).
   - Library catalog integrity & build checks pass (`tsc --noEmit`, `vitest run`, `next build --webpack`, backend test suite).
