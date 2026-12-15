"use strict";

// Loaded with --require before the kit: sets how long --params - waits for
// the end of stdin to PARAMS_WAIT milliseconds, so a test sees the refusal
// of a pipe that never ends without waiting the two minutes.

require("../../skills/easyfontkit/scripts/lib/params").LIMITS.wait = Number(process.env.PARAMS_WAIT);
