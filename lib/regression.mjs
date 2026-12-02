/** Existing CLI entry point: prepare WordPress evidence inside a regression session. */
import { prepareRegression } from './regression-prepare.mjs';
import { runRegressionSession } from './regression-runner.mjs';
import { serveDirectory } from './static-reference.mjs';

export async function runRegression(target, workspace) {
  // A directory reference is served on loopback for this run only, so the plan
  // and every capture see an ordinary origin.
  const source = target.regression.referenceSource;
  const server = source?.type === 'directory' ? await serveDirectory(source.path) : undefined;
  if (server) {
    target = { ...target, regression: { ...target.regression, reference: server.origin } };
    console.log(`⚓ serving reference directory ${server.root} at ${server.origin}`);
  }
  try {
    return await runRegressionSession(workspace, {
      discovery: { acf: 'No field-to-DOM assertions: ACF locations alone do not prove rendered content.' },
      prepare: (run, dir) => prepareRegression(target, dir, run),
    });
  } finally {
    await server?.close();
  }
}
