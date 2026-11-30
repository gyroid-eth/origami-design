/**
 * Created by amandaghassaei on 5/6/17.
 */


function initImporter(globals){

    var reader = new FileReader();

    function importDemoFile(url){
        var extension = url.split(".");
        var name = extension[extension.length-2].split("/");
        name = name[name.length-1];
        extension = extension[extension.length-1];
        // globals.setCreasePercent(0);
        if (extension == "svg"){
            globals.url = url;
            globals.filename = name;
            globals.extension = extension;
            if (!globals.includeCurves) {
                globals.pattern.loadSVG("assets/" + url, true);
            } else {
                globals.curvedFolding.loadSVG("assets/" + url, true);
            }
        } else if (extension == "fold"){
                globals.url = url;
                globals.filename = name;
                globals.extension = extension;
                $.getJSON("assets/" + url, undefined, function (fold) {
                    globals.pattern.setFoldData(fold, true);
                });
        } else {
            console.warn("unknown extension: " + extension);
        }
    }

    // Adobe Illustrator and Cuttle.xyz copy vector shapes as SVG string. By
    // listening for a paste event, we can turn the SVG string into a Blob
    // to load it as the pattern. After this paste handler, it has the same code
    // path as selecting a local file.
    window.addEventListener('paste', function (e) {
        console.log("paste");
        // Make a synthetic svg file from text
        var text = e.clipboardData.getData('text/plain');
        if (text.includes("<svg")) {
            var blob = new Blob([text], {type: 'image/svg+xml'});

            globals.url = null;
            globals.filename = "paste";
            globals.extension = "svg";

            reader.onload = function () {

                $("#vertTol").val(globals.vertTol);
                $("#importSettingsModal").modal("show");
                $('#doSVGImport').unbind("click").click(function (e) {
                    e.preventDefault();
                    $('#doSVGImport').unbind("click");
                    if (!globals.includeCurves) {
                        globals.pattern.loadSVG(reader.result);    
                    } else {
                        globals.curvedFolding.loadSVG(reader.result);
                    }
                });
            }
            reader.readAsDataURL(blob);
        }
    });

    function openFile(file) {
        var extension = file.name.split(".");
        var name = extension[0];
        extension = extension[extension.length - 1];

        if (extension == "svg") {
            reader.onload = function () {
                return function (e) {
                    if (!reader.result) {
                        warnUnableToLoad();
                        return;
                    }
                    $("#vertTol").val(globals.vertTol);
                    $("#importSettingsModal").modal("show");
                    $('#doSVGImport').unbind("click").click(function (e) {
                        e.preventDefault();
                        $('#doSVGImport').unbind("click");
                        globals.filename = name;
                        globals.extension = extension;
                        globals.url = null;
                        if (!globals.includeCurves) {
                            globals.pattern.loadSVG(reader.result);    
                        } else {
                            globals.curvedFolding.loadSVG(reader.result);
                        }
                    });
                }
            }(file);
            reader.readAsDataURL(file);
        } else if (extension == "fold"){
            reader.onload = function () {
                return function (e) {
                    if (!reader.result) {
                        warnUnableToLoad();
                        return;
                    }
                    globals.filename = name;
                    globals.extension = extension;
                    globals.url = null;

                    try {
                        var fold = JSON.parse(reader.result);
                        if (!fold || !fold.vertices_coords || !fold.edges_assignment || !fold.edges_vertices || !fold.faces_vertices){
                            globals.warn("Invalid FOLD file, must contain all of: <br/>" +
                                "<br/>vertices_coords<br/>edges_vertices<br/>edges_assignment<br/>faces_vertices");
                            return;
                        }

                        // spec 1.0 backwards compatibility
                        if (fold.edges_foldAngles){
                            fold.edges_foldAngle = fold.edges_foldAngles;
                            delete fold.edges_foldAngles;
                        }
                        if (fold.edges_foldAngle){
                            globals.pattern.setFoldData(fold);
                            return;
                        }
                        $("#importFoldModal").modal("show");
                        $('#importFoldModal').on('hidden.bs.modal', function () {
                            $('#importFoldModal').off('hidden.bs.modal');
                            if (globals.foldUseAngles) {//todo this should all go to pattern.js
                                globals.setCreasePercent(1);
                                var foldAngles = [];
                                for (var i=0;i<fold.edges_assignment.length;i++){
                                    var assignment = fold.edges_assignment[i];
                                    if (assignment == "F") foldAngles.push(0);
                                    else foldAngles.push(null);
                                }
                                fold.edges_foldAngle = foldAngles;

                                var allCreaseParams = globals.pattern.setFoldData(fold, false, true);
                                var j = 0;
                                var faces = globals.pattern.getTriangulatedFaces();
                                for (var i=0;i<fold.edges_assignment.length;i++){
                                    var assignment = fold.edges_assignment[i];
                                    if (assignment !== "M" && assignment !== "V" && assignment !== "F") continue;
                                    var creaseParams = allCreaseParams[j];
                                    var face1 = faces[creaseParams[0]];
                                    var vec1 = makeVector(fold.vertices_coords[face1[1]]).sub(makeVector(fold.vertices_coords[face1[0]]));
                                    var vec2 = makeVector(fold.vertices_coords[face1[2]]).sub(makeVector(fold.vertices_coords[face1[0]]));
                                    var normal1 = (vec2.cross(vec1)).normalize();
                                    var face2 = faces[creaseParams[2]];
                                    vec1 = makeVector(fold.vertices_coords[face2[1]]).sub(makeVector(fold.vertices_coords[face2[0]]));
                                    vec2 = makeVector(fold.vertices_coords[face2[2]]).sub(makeVector(fold.vertices_coords[face2[0]]));
                                    var normal2 = (vec2.cross(vec1)).normalize();
                                    var angle = Math.abs(normal1.angleTo(normal2));
                                    if (assignment == "M") angle *= -1;
                                    fold.edges_foldAngle[i] = angle * 180 / Math.PI;
                                    creaseParams[5] = fold.edges_foldAngle[i];
                                    j++;
                                }
                                globals.model.buildModel(fold, allCreaseParams);
                                return;
                            }
                            var foldAngles = [];
                            for (var i=0;i<fold.edges_assignment.length;i++){
                                var assignment = fold.edges_assignment[i];
                                if (assignment == "M") foldAngles.push(-180);
                                else if (assignment == "V") foldAngles.push(180);
                                else if (assignment == "F") foldAngles.push(0);
                                else foldAngles.push(null);
                            }
                            fold.edges_foldAngle = foldAngles;
                            globals.pattern.setFoldData(fold);
                        });
                    } catch(err) {
                        globals.warn("Unable to parse FOLD json.");
                        console.log(err);
                    }
                }
            }(file);
            reader.readAsText(file);
        } else {
            globals.warn('Unknown file extension: .' + extension);
            return null;
        }
    }

    window.addEventListener('drop', function(e) {
        e.preventDefault();
        if (e.dataTransfer.items) {
            for (item of e.dataTransfer.items) {
                if (item.kind === "file") {
                    const file = item.getAsFile();
                    openFile(file)
                    break;
                }
            }
        } else {
            for (item of e.dataTransfer.files) {
                openFile(file)
                break;
            }
        }
    });

    window.addEventListener('dragover', function(e) {
        e.preventDefault();
    }, false);

    window.addEventListener('message', function(e) {
        if (!e.data || !e.data.op) return;
        var op = e.data.op;
        var requestId = e.data.requestId || null;
        try {
            if (op === 'importFold' && e.data.fold) {
                var fold = e.data.fold;
                var seq = beginOracleImport(op, {
                    bytes: jsonByteLength(fold),
                    vertices: fold.vertices_coords ? fold.vertices_coords.length : 0,
                    edges: fold.edges_vertices ? fold.edges_vertices.length : 0,
                    faces: fold.faces_vertices ? fold.faces_vertices.length : 0
                }, requestId);
                globals.filename = fold.file_title || 'message';
                globals.extension = 'fold';
                globals.url = null;
                globals.pattern.setFoldData(fold);
                finishOracleImport(op, seq, {requestId: requestId, requireSyncSignal: true});
            } else if (op === 'importSVG' && e.data.svg) {
                var svgSeq = beginOracleImport(op, {
                    bytes: e.data.svg.length,
                    filename: e.data.filename || 'message'
                }, requestId);
                globals.filename = e.data.filename || 'message';
                globals.extension = 'svg';
                globals.url = null;
                if (e.data.vertTol) {
                    globals.vertTol = e.data.vertTol;
                }
                var objectUrl = URL.createObjectURL(new Blob([e.data.svg], {type: 'image/svg+xml'}));
                if (!globals.includeCurves) {
                    globals.pattern.loadSVG(objectUrl);
                } else {
                    globals.curvedFolding.loadSVG(objectUrl);
                }
                finishOracleImport(op, svgSeq, {requestId: requestId, requireSyncSignal: true, objectUrl: objectUrl});
            } else if (op === 'importDemoFile') {
                var demoUrl = normalizeDemoUrl(e.data.url || e.data.assetPath || 'Tessellations/miura-ori.svg');
                var demoSeq = beginOracleImport(op, {url: demoUrl}, requestId);
                importDemoFile(demoUrl);
                finishOracleImport(op, demoSeq, {requestId: requestId, requireSyncSignal: true});
            } else if (op === 'setCreasePercent') {
                setOracleCreasePercent(e.data.percent);
                postOracleAck(op, {requestId: requestId, status: 'ok', stats: getOracleModelStats()});
            } else if (op === 'configure') {
                configureOracle(e.data.options || e.data);
                postOracleAck(op, {requestId: requestId, status: 'ok', stats: getOracleModelStats(), config: oracleConfigSnapshot()});
            } else if (op === 'reset') {
                withOracleRequestId(requestId, function(){ resetOracle(); });
                postOracleAck(op, {requestId: requestId, status: 'reset', stats: getOracleModelStats()});
            } else if (op === 'step') {
                withOracleRequestId(requestId, function(){ stepOracle(e.data.steps); });
                postOracleAck(op, {requestId: requestId, status: 'ok', stats: getOracleModelStats()});
            } else if (op === 'getPositions') {
                withOracleRequestId(requestId, function(){
                    if (globals.dynamicSolver && globals.dynamicSolver.render) globals.dynamicSolver.render();
                });
                postOracleAck(op, {requestId: requestId, status: 'ok', stats: getOracleModelStats()});
            } else if (op === 'pause') {
                if (globals.model && globals.model.pause) globals.model.pause();
                else globals.simulationRunning = false;
                postOracleAck(op, {requestId: requestId, status: 'ok', stats: getOracleModelStats()});
            } else if (op === 'resume') {
                if (globals.model && globals.model.resume) globals.model.resume();
                else globals.simulationRunning = true;
                postOracleAck(op, {requestId: requestId, status: 'ok', stats: getOracleModelStats()});
            } else if (op === 'setNumSteps') {
                globals.numSteps = Math.max(0, Math.floor(Number(e.data.steps) || globals.numSteps));
                postOracleAck(op, {requestId: requestId, status: 'ok', numSteps: globals.numSteps, stats: getOracleModelStats()});
            }
        } catch (err) {
            failOracleRequest(op, err, {requestId: requestId});
        }
    });

    function beginOracleImport(requestOp, extra, requestId) {
        var seq = (globals.osOracleImportSeq || 0) + 1;
        globals.osOracleImportSeq = seq;
        globals.osOracleCurrentImportSeq = seq;
        globals.osOracleCurrentRequestId = requestId || null;
        globals.osOraclePostedFirstPositions = false;
        globals.osOracleLastMetrics = null;
        globals.osOracleLog("OS: " + requestOp + " received", Object.assign({
            requestOp: requestOp,
            requestId: requestId || null,
            importSeq: seq
        }, extra || {}));
        return seq;
    }

    function finishOracleImport(requestOp, importSeq, options) {
        options = options || {};
        var started = Date.now();
        var timeout = options.timeoutMs || 12000;

        function tick() {
            try {
                flushOracleModelSync();
                var stats = getOracleModelStats();
                // Readiness signal: the model is built (numNodes>0) AND the GPU has
                // read back real positions for it (osOraclePostedFirstPositions, set
                // in dynamicSolver.postOraclePositions). The previous needsSync latch
                // was racy — OS's rAF loop set+cleared it between our 50ms ticks, so
                // it never caught the signal and importSVG/importFold timed out even
                // though the model had actually built. We force a readback each tick
                // so this also works while the sim is paused (no automatic render).
                if (stats.numNodes > 0) {
                    withOracleRequestId(options.requestId || null, renderOraclePositions);
                    if (globals.osOraclePostedFirstPositions) {
                        globals.osOracleLog("OS: model built numNodes=" + stats.numNodes, {
                            requestOp: requestOp,
                            requestId: options.requestId || null,
                            importSeq: importSeq,
                            stats: stats
                        });
                        postOracleAck(requestOp, {
                            requestId: options.requestId || null,
                            status: 'loaded',
                            importSeq: importSeq,
                            stats: stats
                        });
                        if (options.objectUrl) URL.revokeObjectURL(options.objectUrl);
                        return;
                    }
                }
                if (Date.now() - started > timeout) {
                    if (options.objectUrl) URL.revokeObjectURL(options.objectUrl);
                    failOracleRequest(requestOp, new Error("Timed out waiting for OS model build"), {
                        requestId: options.requestId || null,
                        importSeq: importSeq,
                        stats: stats,
                        postedFirstPositions: !!globals.osOraclePostedFirstPositions
                    });
                    return;
                }
                window.setTimeout(tick, 50);
            } catch (err) {
                if (options.objectUrl) URL.revokeObjectURL(options.objectUrl);
                failOracleRequest(requestOp, err, {requestId: options.requestId || null, importSeq: importSeq});
            }
        }

        tick();
    }

    function flushOracleModelSync() {
        if (globals.needsSync && globals.model && globals.model.sync) globals.model.sync();
        if (globals.simNeedsSync && globals.model && globals.model.syncSolver) globals.model.syncSolver();
    }

    function renderOraclePositions() {
        var stats = getOracleModelStats();
        if (stats.numNodes > 0 && globals.dynamicSolver && globals.dynamicSolver.render) {
            globals.dynamicSolver.render();
        }
    }

    function getOracleModelStats() {
        var nodes = globals.model && globals.model.getNodes ? globals.model.getNodes() : [];
        var edges = globals.model && globals.model.getEdges ? globals.model.getEdges() : [];
        var faces = globals.model && globals.model.getFaces ? globals.model.getFaces() : [];
        var creases = globals.model && globals.model.getCreases ? globals.model.getCreases() : [];
        return {
            numNodes: nodes ? nodes.length : 0,
            numEdges: edges ? edges.length : 0,
            numFaces: faces ? faces.length : 0,
            numCreases: creases ? creases.length : 0,
            needsSync: !!globals.needsSync,
            simNeedsSync: !!globals.simNeedsSync
        };
    }

    function normalizeDemoUrl(url) {
        url = String(url || '').replace(/^\.?\//, '');
        return url.replace(/^assets\//, '');
    }

    function jsonByteLength(value) {
        try {
            return JSON.stringify(value).length;
        } catch (err) {
            return 0;
        }
    }

    function failOracleRequest(requestOp, err, extra) {
        var message = err && (err.stack || err.message) ? (err.stack || err.message) : String(err);
        if (globals.osOracleError) globals.osOracleError(requestOp, message, extra);
        else console.error(message);
    }

    function setOracleCreasePercent(percent) {
        percent = Number(percent);
        if (!isFinite(percent)) return;
        globals.setCreasePercent(percent);
        globals.shouldChangeCreasePercent = true;
    }

    function configureOracle(options) {
        options = options || {};
        setOracleNumber("axialStiffness", options.axialStiffness, 0, Infinity, "materialHasChanged");
        setOracleNumber("faceStiffness", options.faceStiffness, 0, Infinity, "materialHasChanged");
        setOracleNumber("percentDamping", options.percentDamping, 0, 1, "materialHasChanged");
        setOracleNumber("creaseStiffness", options.creaseStiffness, 0, Infinity, "creaseMaterialHasChanged");
        setOracleNumber("panelStiffness", options.panelStiffness, 0, Infinity, "creaseMaterialHasChanged");
        var integrationType = options.integrationType || options.integration;
        if (integrationType != null) {
            integrationType = String(integrationType).toLowerCase();
            if (integrationType === "euler" || integrationType === "verlet") globals.integrationType = integrationType;
        }
        if (options.numSteps != null) globals.numSteps = Math.max(0, Math.floor(Number(options.numSteps) || globals.numSteps));
        if (options.readbackEnabled != null) globals.osOracleReadbackEnabled = !!options.readbackEnabled;
        flushOracleModelSync();
    }

    function setOracleNumber(key, value, min, max, dirtyFlag) {
        if (value == null) return;
        var n = Number(value);
        if (!isFinite(n)) return;
        globals[key] = Math.max(min, Math.min(max, n));
        if (dirtyFlag) globals[dirtyFlag] = true;
    }

    function oracleConfigSnapshot() {
        return {
            axialStiffness: globals.axialStiffness,
            faceStiffness: globals.faceStiffness,
            creaseStiffness: globals.creaseStiffness,
            panelStiffness: globals.panelStiffness,
            percentDamping: globals.percentDamping,
            integrationType: globals.integrationType,
            numSteps: globals.numSteps,
            readbackEnabled: globals.osOracleReadbackEnabled
        };
    }

    function stepOracle(steps) {
        steps = Math.max(0, Math.floor(Number(steps) || globals.numSteps));
        if (globals.model && globals.model.step) globals.model.step(steps);
    }

    function resetOracle() {
        if (!globals.model || !globals.model.reset) {
            throw new Error("OS model reset is unavailable before a model is loaded");
        }
        // model.reset() restores the solver's original-position textures and zeros both
        // velocity histories. Force a tagged readback before ack so callers can prove that
        // reset changed the actual GPU state rather than merely accepting the command.
        globals.model.reset();
        renderOraclePositions();
    }

    function withOracleRequestId(requestId, fn) {
        var prev = globals.osOracleActiveRequestId || null;
        globals.osOracleActiveRequestId = requestId || prev;
        try {
            return fn();
        } finally {
            globals.osOracleActiveRequestId = prev;
        }
    }

    function postOracleAck(requestOp, extra) {
        if (globals.osOracleLog) {
            globals.osOracleLog("OS: ack " + requestOp, Object.assign({
                requestOp: requestOp
            }, extra || {}));
        }
        if (!globals.osOraclePost) return;
        globals.osOraclePost(Object.assign({
            op: 'osAck',
            requestOp: requestOp,
            requestId: extra && extra.requestId || null,
            frame: globals.osOracleFrame || 0,
            creasePercent: globals.creasePercent,
            metrics: globals.osOracleLastMetrics || null
        }, extra || {}));
    }

    $("#fileSelector").change(function(e) {
        var files = e.target.files; // FileList object
        if (files.length < 1) {
            return;
        }
        openFile(files[0])
        $(e.target).val("");
    });

    function makeVector(v){
        if (v.length == 2) return makeVector2(v);
        return makeVector3(v);
    }
    function makeVector2(v){
        return new THREE.Vector2(v[0], v[1]);
    }
    function makeVector3(v){
        return new THREE.Vector3(v[0], v[1], v[2]);
    }

    function warnUnableToLoad(){
        globals.warn("Unable to load file.");
    }

    return {
        importDemoFile: importDemoFile
    }
}
