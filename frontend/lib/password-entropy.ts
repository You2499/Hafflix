import { ZxcvbnFactory, type ZxcvbnResult } from "@zxcvbn-ts/core";
import * as zxcvbnCommonPackage from "@zxcvbn-ts/language-common";
import * as zxcvbnEnPackage from "@zxcvbn-ts/language-en";

// Initialize zxcvbn singleton once with common and English dictionaries
const zxcvbn = new ZxcvbnFactory({
  dictionary: {
    ...zxcvbnCommonPackage.dictionary,
    ...zxcvbnEnPackage.dictionary,
  },
  graphs: zxcvbnCommonPackage.adjacencyGraphs,
  translations: zxcvbnEnPackage.translations,
});

export interface PasswordEntropyAnalysis {
  score: number; // 0 (weakest) to 4 (strongest)
  label: "Very Weak" | "Weak" | "Fair" | "Good" | "Strong";
  warning?: string;
  suggestion?: string;
  colorClass: string;
}

export function evaluatePasswordEntropy(password: string): PasswordEntropyAnalysis {
  if (!password) {
    return {
      score: 0,
      label: "Very Weak",
      colorClass: "bg-[#262626]",
    };
  }

  const result: ZxcvbnResult = zxcvbn.check(password);
  const score = result.score;

  let label: PasswordEntropyAnalysis["label"];
  let colorClass: string;

  switch (score) {
    case 0:
      label = "Very Weak";
      colorClass = "bg-[#E60023]";
      break;
    case 1:
      label = "Weak";
      colorClass = "bg-[#E60023]";
      break;
    case 2:
      label = "Fair";
      colorClass = "bg-[#F59E0B]";
      break;
    case 3:
      label = "Good";
      colorClass = "bg-[#10B981]";
      break;
    case 4:
    default:
      label = "Strong";
      colorClass = "bg-[#06B6D4]";
      break;
  }

  return {
    score,
    label,
    warning: result.feedback.warning || undefined,
    suggestion: result.feedback.suggestions[0] || undefined,
    colorClass,
  };
}
