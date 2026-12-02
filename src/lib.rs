#[cfg(any(test, target_arch = "wasm32"))]
mod displacement;

#[cfg(any(test, target_arch = "wasm32"))]
mod outline_wrap;

#[cfg(any(test, target_arch = "wasm32"))]
mod pattern;

#[cfg(target_arch = "wasm32")]
mod component {
    use std::collections::BTreeSet;

    use serde::{Deserialize, Serialize, de::DeserializeOwned};
    use serde_json::json;

    use crate::displacement::{IndexedMesh, Options, Projection, displace};
    use crate::pattern::Pattern;

    wit_bindgen::generate!({ path: "wit", world: "surface-texture" });

    use craft::plugin::{
        commands, control,
        types::{CommandFailure, FieldFailure, PluginError},
    };
    use exports::craft::plugin::entry::Guest;

    const COMMAND_JSON_LIMIT: usize = 1024 * 1024;

    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Parameters {
        body: Vec<BodyPick>,
        #[serde(default)]
        pattern: Pattern,
        #[serde(default)]
        projection: Projection,
        #[serde(default = "default_scale")]
        scale_mm: f64,
        #[serde(default = "default_depth")]
        depth_mm: f64,
        #[serde(default = "default_resolution")]
        resolution_mm: f64,
    }

    #[derive(Deserialize)]
    struct BodyPick {
        #[serde(rename = "type")]
        kind: String,
        name: String,
    }

    #[derive(Deserialize)]
    struct BodyMesh {
        component: u64,
        frame: String,
        positions: Vec<[f64; 3]>,
        triangles: Vec<[u32; 3]>,
    }

    #[derive(Deserialize)]
    struct Design {
        bodies: Vec<DesignBody>,
    }

    #[derive(Deserialize)]
    struct DesignBody {
        name: String,
        feature: u64,
        visible: bool,
    }

    #[derive(Deserialize)]
    struct Preview {
        preview: bool,
    }

    #[derive(Deserialize)]
    struct AddedFeature {
        feature: u64,
        error: Option<String>,
    }

    struct SurfaceTexture;

    impl Guest for SurfaceTexture {
        fn execute(entry: String, parameters: String) -> Result<String, PluginError> {
            if entry != "apply" {
                return Err(invalid("entry", "Unknown surface texture command"));
            }
            let parameters: Parameters = serde_json::from_str(&parameters)
                .map_err(|error| invalid("parameters", error.to_string()))?;
            let [pick] = parameters.body.as_slice() else {
                return Err(invalid("body", "Select exactly one body"));
            };
            if pick.kind != "body" || pick.name.trim().is_empty() {
                return Err(invalid("body", "Select exactly one body"));
            }

            check_cancelled()?;
            let before = inspect_design()?;
            let mut matching = before.bodies.iter().filter(|body| body.name == pick.name);
            let original = matching
                .next()
                .ok_or_else(|| invalid("body", "The selected body is no longer available"))?;
            if !original.visible || matching.next().is_some() {
                return Err(invalid(
                    "body",
                    "Select one visible body with an unambiguous name",
                ));
            }

            let source: BodyMesh = call("model.mesh", &json!({"body": pick.name}))?;
            if source.component != 0 || source.frame != "component-local-mm" {
                return Err(PluginError::Unsupported(
                    "Select a top-level body in the design. Assembly occurrences are outside the prototype scope.".into(),
                ));
            }
            if source.positions.is_empty() || source.triangles.is_empty() {
                return Err(invalid("body", "The selected body has no mesh"));
            }

            let preview: Preview = call("plugin.preview", &json!({}))?;
            let mesh = displace(
                IndexedMesh {
                    positions: source.positions,
                    triangles: source.triangles,
                },
                Options {
                    pattern: parameters.pattern,
                    projection: parameters.projection,
                    scale_mm: parameters.scale_mm,
                    depth_mm: parameters.depth_mm,
                    resolution_mm: parameters.resolution_mm,
                },
            )
            .map_err(|message| invalid("texture", message))?;
            check_cancelled()?;

            let name = textured_name(&pick.name, &before.bodies);
            let request = json!({
                "feature": {
                    "type": "mesh_import",
                    "component": 0,
                    "name": name,
                    "body_names": [&name],
                    "file": "Generated surface texture",
                    "meshes": [{
                        "name": name,
                        "positions": mesh.positions.as_flattened(),
                        "triangles": mesh.triangles.as_flattened(),
                    }]
                }
            });
            let added: AddedFeature = call("timeline.add", &request)?;
            if let Some(reason) = added.error {
                return Err(command_failed("timeline.add", reason));
            }
            check_cancelled()?;
            let after = inspect_design()?;
            let mut outputs = after
                .bodies
                .iter()
                .filter(|body| body.feature == added.feature);
            let inserted = outputs.next().ok_or_else(|| {
                command_failed("timeline.add", "SolidCraft did not create a mesh body")
            })?;
            if outputs.next().is_some() {
                return Err(command_failed(
                    "timeline.add",
                    "SolidCraft created more than one mesh body",
                ));
            }

            Ok(json!({
                "feature": added.feature,
                "name": inserted.name,
                "vertices": mesh.positions.len(),
                "triangles": mesh.triangles.len(),
                "preview": preview.preview,
            })
            .to_string())
        }
    }

    fn default_scale() -> f64 {
        4.0
    }

    fn default_depth() -> f64 {
        0.25
    }

    fn default_resolution() -> f64 {
        1.0
    }

    fn inspect_design() -> Result<Design, PluginError> {
        call(
            "document.inspect",
            &json!({"bodies": true, "measure": false, "timeline": false, "sketch_counts": false}),
        )
    }

    fn textured_name(source: &str, bodies: &[DesignBody]) -> String {
        let base = format!("Textured {source}");
        let names: BTreeSet<&str> = bodies.iter().map(|body| body.name.as_str()).collect();
        let mut candidate = base.clone();
        let mut suffix = 2;
        while names.contains(candidate.as_str()) {
            candidate = format!("{base} {suffix}");
            suffix += 1;
        }
        candidate
    }

    fn call<T: DeserializeOwned>(command: &str, args: &impl Serialize) -> Result<T, PluginError> {
        let request = serde_json::to_string(args).map_err(|error| {
            command_failed(
                command,
                format!("Could not encode command arguments: {error}"),
            )
        })?;
        if request.len() >= COMMAND_JSON_LIMIT {
            return Err(PluginError::LimitExceeded(
                "The textured mesh exceeds SolidCraft's 1 MiB command limit. Increase the mesh resolution distance or choose a smaller body."
                    .into(),
            ));
        }
        let response = commands::run(command, &request)?;
        serde_json::from_str(&response).map_err(|error| {
            command_failed(
                command,
                format!("Could not read the SolidCraft response: {error}"),
            )
        })
    }

    fn check_cancelled() -> Result<(), PluginError> {
        if control::cancelled() {
            Err(PluginError::Cancelled)
        } else {
            Ok(())
        }
    }

    fn invalid(field: &str, reason: impl Into<String>) -> PluginError {
        PluginError::InvalidInput(FieldFailure {
            field: field.into(),
            reason: reason.into(),
        })
    }

    fn command_failed(command: &str, reason: impl Into<String>) -> PluginError {
        PluginError::CommandFailed(CommandFailure {
            command: command.into(),
            reason: reason.into(),
        })
    }

    export!(SurfaceTexture);
}
