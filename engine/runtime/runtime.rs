// SPDX-License-Identifier: AGPL-3.0-only
use javy_plugin_api::{
    Config,
    javy::{
        Runtime,
        quickjs::{TypedArray, prelude::Func},
    },
};

// Binary requests never share a stream with text. wasm-merge resolves these
// private imports against streams.wat before the component is assembled.
#[link(wasm_import_module = "wasi_snapshot_preview1")]
unsafe extern "C" {
    fn bumpmesh_command(packet: *const u8, len: usize) -> u32;
    fn bumpmesh_validate(packet: *const u8, len: usize) -> u32;
}

fn request(data: TypedArray<'_, u8>, send: unsafe extern "C" fn(*const u8, usize) -> u32) -> u32 {
    // SAFETY: the two synchronous adapters only read the packet. Neither
    // calls back into QuickJS while the typed array is borrowed.
    unsafe {
        match data.as_bytes() {
            Some(bytes) => send(bytes.as_ptr(), bytes.len()),
            None => 28,
        }
    }
}

fn bind(runtime: Runtime) -> Runtime {
    runtime.context().with(|ctx| {
        let globals = ctx.globals();
        globals
            .set(
                "bumpmeshCommand",
                Func::from(|data: TypedArray<'_, u8>| request(data, bumpmesh_command)),
            )
            .unwrap();
        globals
            .set(
                "bumpmeshValidate",
                Func::from(|data: TypedArray<'_, u8>| request(data, bumpmesh_validate)),
            )
            .unwrap();
    });
    runtime
}

#[unsafe(export_name = "_start")]
pub extern "C" fn start() {
    javy_plugin_api::initialize_runtime(
        || {
            let mut config = Config::default();
            config.event_loop(true);
            config.text_encoding(true).javy_stream_io(true);
            config
        },
        bind,
    )
    .unwrap();

    // The compiler runs only at build time. Never load guest-supplied bytecode.
    #[cfg(not(feature = "compiler"))]
    javy_plugin_api::invoke(include_bytes!("engine.bc"), None).unwrap();
}
