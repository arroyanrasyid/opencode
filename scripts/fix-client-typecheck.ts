const path = "packages/schema/src/model.ts"
const content = await Bun.file(path).text()
const target = `export const ID = Schema.String.pipe(Schema.brand("Model.ID"))`
const replacement = `export const ID = Schema.String.pipe(\n  Schema.brand("Model.ID"),\n  Schema.annotate({ identifier: "Model.ID" }),\n)`

if (content.includes(target)) {
  await Bun.write(path, content.replace(target, replacement))
  console.log("[updated] packages/schema/src/model.ts")
}