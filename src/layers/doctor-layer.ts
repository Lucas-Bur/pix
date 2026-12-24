import { NodeServices } from "@effect/platform-node"
import { Layer } from "effect"

import { CheckSetupLive } from "../application/check-setup.js"
import { ConfigStoreLive } from "../services/config-store.js"
import { ModelServerLive } from "../services/model-server.js"
import { ProjectRegistryLive } from "../services/project-registry.js"
import { QueryAliasStoreLive } from "../services/query-alias-store.js"
import { ScannerLive } from "../services/scanner.js"
import { SetupInspectorLive } from "../services/setup-inspector.js"

/**
 * Layer for `pix doctor`. It must build on a damaged installation, so it contains no adapter that
 * opens the index or loads a native module.
 */
export const DoctorLayer = CheckSetupLive.pipe(
  Layer.provide(
    Layer.mergeAll(
      ConfigStoreLive,
      ModelServerLive,
      ProjectRegistryLive,
      QueryAliasStoreLive,
      ScannerLive,
      SetupInspectorLive,
    ),
  ),
  Layer.provide(NodeServices.layer),
)
