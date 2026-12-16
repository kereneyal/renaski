/** @jsxImportSource hono/jsx */
import { Hono } from 'hono';
import { isEmployerMode } from '../employer-mode';
import { ManagePage } from '../pages/manage';

/** The hub behind Manage (ADR 1054): a list of links, read from the shell's map. */
export const manageRoute = new Hono();

manageRoute.get('/manage', (c) => c.html(<ManagePage employerMode={isEmployerMode()} />));
