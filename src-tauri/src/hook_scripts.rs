use crate::error::{CommandError, ErrorKind};
use rquickjs::{Context, Function, Runtime, Value};
use serde_json::Value as Json;
use std::time::{Duration, Instant};

const MAX_SOURCE: usize = 32 * 1024;
const MAX_PAYLOAD: usize = 32 * 1024;
const MAX_OUTPUT: usize = 4096;

pub fn evaluate(source: &str, payload: Json) -> Result<Json, CommandError> {
    let rejected = |message: &str| CommandError::new(ErrorKind::InvalidInput, message);
    let input = payload.to_string();
    if source.len() > MAX_SOURCE || input.len() > MAX_PAYLOAD {
        return Err(rejected("hook script or input exceeds the size limit"));
    }
    let runtime = Runtime::new().map_err(|_| rejected("cannot initialize hook engine"))?;
    runtime.set_memory_limit(8 * 1024 * 1024);
    runtime.set_max_stack_size(256 * 1024);
    let start = Instant::now();
    runtime.set_interrupt_handler(Some(Box::new(move || {
        start.elapsed() >= Duration::from_millis(150)
    })));
    // Bare JavaScript context: no module loader, OS APIs, host callbacks, storage, or networking.
    let context =
        Context::full(&runtime).map_err(|_| rejected("cannot initialize hook context"))?;
    context.with(|ctx| {
        let result = (|| -> rquickjs::Result<Option<String>> {
            let argument = ctx.json_parse(input)?;
            let function: Function = ctx.eval(format!("({source}\n)"))?;
            let result: Value = function.call((argument,))?;
            if result.is_promise() {
                return Err(rquickjs::Error::new_from_js(
                    "Promise",
                    "synchronous hook result",
                ));
            }
            ctx.json_stringify(result)?
                .map(|value| value.to_string())
                .transpose()
        })()
        .map_err(|_| rejected("hook script failed or exceeded its execution limit"))?;
        match result {
            None => Ok(Json::Null),
            Some(json) if json.len() <= MAX_OUTPUT => {
                serde_json::from_str(&json).map_err(|_| rejected("invalid hook result"))
            }
            Some(_) => Err(rejected("hook result exceeds the size limit")),
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn pure_js_runs_without_host_api() {
        let out = evaluate("event => ({ stem: event.documentName.replace(/\\.md$/, ''), fs: typeof require, net: typeof fetch, dom: typeof document, ipc: typeof __TAURI_INTERNALS__ })", json!({"documentName":"会議.md"})).unwrap();
        assert_eq!(
            out,
            json!({"stem":"会議","fs":"undefined","net":"undefined","dom":"undefined","ipc":"undefined"})
        );
        assert!(evaluate("() => import('node:fs')", Json::Null).is_err());
        assert_eq!(evaluate("() => undefined", Json::Null).unwrap(), Json::Null);
    }

    #[test]
    fn bundled_example_is_a_regular_user_script() {
        let source = include_str!("../../docs/hook-examples/name-images-by-note.js");
        assert_eq!(
            evaluate(source, json!({"target":"file","documentName":"会議.md"})).unwrap(),
            json!({"subfolder":"images","stem":"会議","insert":true})
        );
        assert_eq!(
            evaluate(source, json!({"target":"folder","documentName":null})).unwrap(),
            Json::Null
        );
    }

    #[test]
    fn rejects_exceptions_infinite_loop_and_large_output() {
        assert!(evaluate("() => { throw 1 }", Json::Null).is_err());
        assert!(evaluate("() => { while (true) {} }", Json::Null).is_err());
        assert!(evaluate("() => 'x'.repeat(4097)", Json::Null).is_err());
    }
}
