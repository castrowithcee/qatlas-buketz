/** Tells a task from another address below aufgaben/, which the interception catches too. */
export const isTaskId = (segment: string) =>
  /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(segment);
