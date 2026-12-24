// CC§3
export const MAY_TELL_THE_MODEL = '"type":"(assistant|user|command_permissions|model)"'

// CC§3 CC§13
export const OPENS_A_TURN_IN_PERL_AND_AWK =
  '/"type":"user"/ && !/"isSidechain":true|"isCompactSummary":true|"type":"tool_result"|"type":"assistant"/ && (!/"isMeta":true/ || /"turnOrigin":"/)'

// CC§3
export const SKILL_NAMES_THE_MODEL_IN_PERL_AND_AWK = '/"type":"command_permissions".*"model":"/'
