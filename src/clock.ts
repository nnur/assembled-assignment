/** Where "now" comes from: real time, unless SIM_START_AT is set. */
export class Clock {
  private constructor() {}

  static getCurrentDate(): Date {
    const { SIM_START_AT, PROCESS_START_TIME, SIM_SPEED } = process.env;
    if (!SIM_START_AT) return new Date();

    const startTime = Date.parse(SIM_START_AT);
    const processStartTime = PROCESS_START_TIME ? Date.parse(PROCESS_START_TIME) : performance.timeOrigin;
    if (Number.isNaN(startTime) || Number.isNaN(processStartTime)) {
      throw new Error("SIM_START_AT and PROCESS_START_TIME must be valid dates");
    }
    const speed = Number(SIM_SPEED ?? 1);

    const offset = (Date.now() - processStartTime) * speed;
    return new Date(startTime + offset);
  }
}
