/**
 * The lowest port of the ephemeral range of the supported operating systems:
 * 32768 to 60999 on Linux and 49152 to 65535 on macOS.
 */
const EPHEMERAL_PORT_MIN = 32768;
const EPHEMERAL_PORT_MAX = 65535;

/**
 * The problem with a test database address, or undefined when there is none.
 *
 * For `localhost` the client tries `::1` first. When nothing listens there and
 * the port is in the ephemeral range, the client can pick the same port as its
 * source and connect to itself. That connection never answers.
 */
const testDatabasePortProblem = ({ host, port }) => {
  const value = Number(port);
  if (
    String(host).trim().toLowerCase() !== "localhost" ||
    !Number.isInteger(value) ||
    value < EPHEMERAL_PORT_MIN ||
    value > EPHEMERAL_PORT_MAX
  ) {
    return undefined;
  }
  return (
    `DB_PORT ${value} is in the ephemeral port range (${EPHEMERAL_PORT_MIN} to ${EPHEMERAL_PORT_MAX}) ` +
    "and DB_HOST is localhost, so the client can connect to itself on ::1 and stall. " +
    `Publish the test database on a port below ${EPHEMERAL_PORT_MIN}.`
  );
};

module.exports = { testDatabasePortProblem };
