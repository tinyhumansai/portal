/**
 * The Agent Skill, embedded at build time so `portal skill` works from an
 * installed package without reading anything from disk.
 */
import skill from "../../skills/portal/SKILL.md";

/** The text of `skills/portal/SKILL.md`. */
export const SKILL: string = skill;
