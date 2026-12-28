export const FROM_A_SESSION = '(From the session '
const KOLOFT_SPEAKS = '(From Koloft:'
export const FROM_KOLOFT = `${KOLOFT_SPEAKS}) `
export const koloftSpeaks = (text: string): boolean => text.startsWith(KOLOFT_SPEAKS)
export const A_HELPER_HAS_IT = `${FROM_KOLOFT}The owner asked for something, and Koloft hands it to a helper of yours, which has the request and reports back to you. Nothing is needed from you now.`
