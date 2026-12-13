import { arg, defineFunction, defineModule } from "@/core/define"

const wrap = (name: string, mark: string, pattern: RegExp) =>
  defineFunction({
    name,
    args: [arg.string()],
    run: (_ctx, s) => `${mark}${s.replace(pattern, "\\$1")}${mark}`,
  })

export default defineModule({
  name: "formatting",
  functions: [
    wrap("$bold", "**", /(\*)/g),
    wrap("$italic", "_", /([*_])/g),
    wrap("$underline", "__", /(_)/g),
    wrap("$strikethrough", "~~", /(~)/g),
    wrap("$spoiler", "||", /(\|)/g),
    wrap("$inlineCode", "`", /(`)/g),
    defineFunction({ name: "$subtext", args: [arg.string()], run: (_ctx, s) => `-# ${s}` }),
    defineFunction({
      name: "$hyperlink",
      args: [arg.string(), arg.string()],
      run: (_ctx, text, url) => `[${text}](${url})`,
    }),
    defineFunction({
      name: "$codeBlock",
      args: [arg.string(), arg.string().optional()],
      run: (_ctx, s, lang = "") => `\`\`\`${lang}\n${s.replace(/(`)/g, "\\$1")}\n\`\`\``,
    }),
  ],
})
