# Frontend Development Guidelines

> Best practices for frontend development in this project.

---

## Overview

This directory contains guidelines for frontend development. Fill in each file with your project's specific conventions.

---

## Guidelines Index

| Guide | Description | Status |
|-------|-------------|--------|
| [Directory Structure](./directory-structure.md) | Module organization and file layout | Active |
| [Component Guidelines](./component-guidelines.md) | Component patterns and gallery loading contracts | Active |
| [Hook Guidelines](./hook-guidelines.md) | Custom hooks, data fetching patterns | To fill |
| [State Management](./state-management.md) | Pinia ownership and scoped gallery server-state reuse | Active |
| [Quality Guidelines](./quality-guidelines.md) | Quality gates, forbidden patterns, testing and observability contracts | Active |
| [Type Safety](./type-safety.md) | Type patterns, validation | Active |
| [Image Organization Contract](./image-organization-contract.md) | R2 metadata, collection API, and UI synchronization | Active |
| [Image Access Contract](./image-access-contract.md) | Visibility, admin sessions, and media cache isolation | Active |
| [Share Link Contract](./share-link-contract.md) | Revocable unlisted access tokens and URL propagation | Active |
| [Local Dev Config Contract](./local-dev-config-contract.md) | Fork-safe Cloudflare config/env/proxy and rebuild script wiring | Active |

---

## How to Fill These Guidelines

For each guideline file:

1. Document your project's **actual conventions** (not ideals)
2. Include **code examples** from your codebase
3. List **forbidden patterns** and why
4. Add **common mistakes** your team has made

The goal is to help AI assistants and new team members understand how YOUR project works.

---

**Language**: All documentation should be written in **English**.
