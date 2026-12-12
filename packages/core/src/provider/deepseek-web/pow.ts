import path from "node:path"
import os from "node:os"
import { mkdir } from "node:fs/promises"

export interface PowChallenge {
  algorithm: string
  challenge: string
  salt: string
  difficulty: number
  expire_at: number
  signature: string
  target_path: string
}

interface DeepSeekWasmExports {
  memory: WebAssembly.Memory
  __wbindgen_add_to_stack_pointer: (delta: number) => number
  __wbindgen_export_0: (size: number, align: number) => number
  wasm_solve: (
    retptr: number,
    challengePtr: number,
    challengeLen: number,
    prefixPtr: number,
    prefixLen: number,
    difficulty: number,
  ) => void
}

const WASM_CACHE_PATH = path.join(
  os.homedir(),
  ".local",
  "share",
  "opencode",
  "cache",
  "deepseek-web",
  "sha3_wasm_bg.wasm",
)

const WASM_SOURCE_URL =
  "https://raw.githubusercontent.com/DhruvProgrammer/deepseekWEB-2-API/main/deepseek_web2api/sha3_wasm_bg.wasm"

let cachedInstance: WebAssembly.Instance | null = null

async function loadWasmInstance(): Promise<WebAssembly.Instance> {
  if (cachedInstance) return cachedInstance

  const localFile = Bun.file(WASM_CACHE_PATH)
  let bytes: Uint8Array
  if (await localFile.exists()) {
    bytes = await localFile.bytes()
  } else {
    const response = await fetch(WASM_SOURCE_URL)
    if (!response.ok) {
      throw new Error(`Failed to download DeepSeek PoW WASM: HTTP ${response.status}`)
    }
    bytes = new Uint8Array(await response.arrayBuffer())
    await mkdir(path.dirname(WASM_CACHE_PATH), { recursive: true })
    await Bun.write(WASM_CACHE_PATH, bytes)
  }

  const instantiated = await WebAssembly.instantiate(bytes, {})
  cachedInstance = instantiated.instance
  return cachedInstance
}

function writeUtf8(exports: DeepSeekWasmExports, text: string): { ptr: number; len: number } {
  const encoded = new TextEncoder().encode(text)
  const ptr = exports.__wbindgen_export_0(encoded.length, 1)
  new Uint8Array(exports.memory.buffer, ptr, encoded.length).set(encoded)
  return { ptr, len: encoded.length }
}

export async function solveDeepSeekPow(challenge: PowChallenge): Promise<string> {
  if (challenge.algorithm !== "DeepSeekHashV1") {
    throw new Error(`Unsupported DeepSeek PoW algorithm: ${challenge.algorithm}`)
  }

  const instance = await loadWasmInstance()
  const exports = instance.exports as unknown as DeepSeekWasmExports

  const prefix = `${challenge.salt}_${challenge.expire_at}_`
  const retptr = exports.__wbindgen_add_to_stack_pointer(-16)

  const chBuf = writeUtf8(exports, challenge.challenge)
  const pxBuf = writeUtf8(exports, prefix)

  exports.wasm_solve(retptr, chBuf.ptr, chBuf.len, pxBuf.ptr, pxBuf.len, challenge.difficulty)

  const view = new DataView(exports.memory.buffer)
  const status = view.getInt32(retptr, true)
  const answer = view.getFloat64(retptr + 8, true)
  exports.__wbindgen_add_to_stack_pointer(16)

  if (status === 0) {
    throw new Error("DeepSeek WASM PoW solver returned failure status")
  }

  const payload = JSON.stringify({
    algorithm: challenge.algorithm,
    challenge: challenge.challenge,
    salt: challenge.salt,
    answer: Math.floor(answer),
    signature: challenge.signature,
    target_path: challenge.target_path,
  })

  return Buffer.from(payload, "utf8").toString("base64")
}
