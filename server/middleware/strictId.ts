import type { RequestParamHandler } from 'express';
import { parseId } from '../validate.js';

/**
 * `router.param('id', strictId('…'))` : un identifiant mal écrit est une ligne
 * inconnue (404) pour TOUTES les routes du routeur, avant leur première lecture.
 */
export const strictId = (notFound: string): RequestParamHandler => (_req, res, next, id) => {
  if (parseId(id) === null) res.status(404).json({ error: notFound });
  else next();
};
