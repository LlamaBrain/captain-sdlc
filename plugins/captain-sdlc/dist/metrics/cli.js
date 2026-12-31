import { createRequire as __nodeRequire } from 'node:module'; const require = __nodeRequire(import.meta.url);
var __defProp = Object.defineProperty;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __esm = (fn, res) => function __init() {
  return fn && (res = (0, fn[__getOwnPropNames(fn)[0]])(fn = 0)), res;
};
var __export = (target, all) => {
  for (var name in all)
    __defProp(target, name, { get: all[name], enumerable: true });
};

// node_modules/zod/v3/helpers/util.js
var util, objectUtil, ZodParsedType, getParsedType;
var init_util = __esm({
  "node_modules/zod/v3/helpers/util.js"() {
    (function(util2) {
      util2.assertEqual = (_) => {
      };
      function assertIs(_arg) {
      }
      util2.assertIs = assertIs;
      function assertNever(_x) {
        throw new Error();
      }
      util2.assertNever = assertNever;
      util2.arrayToEnum = (items) => {
        const obj = {};
        for (const item of items) {
          obj[item] = item;
        }
        return obj;
      };
      util2.getValidEnumValues = (obj) => {
        const validKeys = util2.objectKeys(obj).filter((k) => typeof obj[obj[k]] !== "number");
        const filtered = {};
        for (const k of validKeys) {
          filtered[k] = obj[k];
        }
        return util2.objectValues(filtered);
      };
      util2.objectValues = (obj) => {
        return util2.objectKeys(obj).map(function(e) {
          return obj[e];
        });
      };
      util2.objectKeys = typeof Object.keys === "function" ? (obj) => Object.keys(obj) : (object4) => {
        const keys = [];
        for (const key2 in object4) {
          if (Object.prototype.hasOwnProperty.call(object4, key2)) {
            keys.push(key2);
          }
        }
        return keys;
      };
      util2.find = (arr, checker) => {
        for (const item of arr) {
          if (checker(item))
            return item;
        }
        return void 0;
      };
      util2.isInteger = typeof Number.isInteger === "function" ? (val) => Number.isInteger(val) : (val) => typeof val === "number" && Number.isFinite(val) && Math.floor(val) === val;
      function joinValues(array, separator = " | ") {
        return array.map((val) => typeof val === "string" ? `'${val}'` : val).join(separator);
      }
      util2.joinValues = joinValues;
      util2.jsonStringifyReplacer = (_, value) => {
        if (typeof value === "bigint") {
          return value.toString();
        }
        return value;
      };
    })(util || (util = {}));
    (function(objectUtil2) {
      objectUtil2.mergeShapes = (first, second) => {
        return {
          ...first,
          ...second
          // second overwrites first
        };
      };
    })(objectUtil || (objectUtil = {}));
    ZodParsedType = util.arrayToEnum([
      "string",
      "nan",
      "number",
      "integer",
      "float",
      "boolean",
      "date",
      "bigint",
      "symbol",
      "function",
      "undefined",
      "null",
      "array",
      "object",
      "unknown",
      "promise",
      "void",
      "never",
      "map",
      "set"
    ]);
    getParsedType = (data) => {
      const t = typeof data;
      switch (t) {
        case "undefined":
          return ZodParsedType.undefined;
        case "string":
          return ZodParsedType.string;
        case "number":
          return Number.isNaN(data) ? ZodParsedType.nan : ZodParsedType.number;
        case "boolean":
          return ZodParsedType.boolean;
        case "function":
          return ZodParsedType.function;
        case "bigint":
          return ZodParsedType.bigint;
        case "symbol":
          return ZodParsedType.symbol;
        case "object":
          if (Array.isArray(data)) {
            return ZodParsedType.array;
          }
          if (data === null) {
            return ZodParsedType.null;
          }
          if (data.then && typeof data.then === "function" && data.catch && typeof data.catch === "function") {
            return ZodParsedType.promise;
          }
          if (typeof Map !== "undefined" && data instanceof Map) {
            return ZodParsedType.map;
          }
          if (typeof Set !== "undefined" && data instanceof Set) {
            return ZodParsedType.set;
          }
          if (typeof Date !== "undefined" && data instanceof Date) {
            return ZodParsedType.date;
          }
          return ZodParsedType.object;
        default:
          return ZodParsedType.unknown;
      }
    };
  }
});

// node_modules/zod/v3/ZodError.js
var ZodIssueCode, quotelessJson, ZodError;
var init_ZodError = __esm({
  "node_modules/zod/v3/ZodError.js"() {
    init_util();
    ZodIssueCode = util.arrayToEnum([
      "invalid_type",
      "invalid_literal",
      "custom",
      "invalid_union",
      "invalid_union_discriminator",
      "invalid_enum_value",
      "unrecognized_keys",
      "invalid_arguments",
      "invalid_return_type",
      "invalid_date",
      "invalid_string",
      "too_small",
      "too_big",
      "invalid_intersection_types",
      "not_multiple_of",
      "not_finite"
    ]);
    quotelessJson = (obj) => {
      const json = JSON.stringify(obj, null, 2);
      return json.replace(/"([^"]+)":/g, "$1:");
    };
    ZodError = class _ZodError extends Error {
      get errors() {
        return this.issues;
      }
      constructor(issues) {
        super();
        this.issues = [];
        this.addIssue = (sub) => {
          this.issues = [...this.issues, sub];
        };
        this.addIssues = (subs = []) => {
          this.issues = [...this.issues, ...subs];
        };
        const actualProto = new.target.prototype;
        if (Object.setPrototypeOf) {
          Object.setPrototypeOf(this, actualProto);
        } else {
          this.__proto__ = actualProto;
        }
        this.name = "ZodError";
        this.issues = issues;
      }
      format(_mapper) {
        const mapper = _mapper || function(issue) {
          return issue.message;
        };
        const fieldErrors = { _errors: [] };
        const processError = (error) => {
          for (const issue of error.issues) {
            if (issue.code === "invalid_union") {
              issue.unionErrors.map(processError);
            } else if (issue.code === "invalid_return_type") {
              processError(issue.returnTypeError);
            } else if (issue.code === "invalid_arguments") {
              processError(issue.argumentsError);
            } else if (issue.path.length === 0) {
              fieldErrors._errors.push(mapper(issue));
            } else {
              let curr = fieldErrors;
              let i = 0;
              while (i < issue.path.length) {
                const el = issue.path[i];
                const terminal = i === issue.path.length - 1;
                if (!terminal) {
                  curr[el] = curr[el] || { _errors: [] };
                } else {
                  curr[el] = curr[el] || { _errors: [] };
                  curr[el]._errors.push(mapper(issue));
                }
                curr = curr[el];
                i++;
              }
            }
          }
        };
        processError(this);
        return fieldErrors;
      }
      static assert(value) {
        if (!(value instanceof _ZodError)) {
          throw new Error(`Not a ZodError: ${value}`);
        }
      }
      toString() {
        return this.message;
      }
      get message() {
        return JSON.stringify(this.issues, util.jsonStringifyReplacer, 2);
      }
      get isEmpty() {
        return this.issues.length === 0;
      }
      flatten(mapper = (issue) => issue.message) {
        const fieldErrors = {};
        const formErrors = [];
        for (const sub of this.issues) {
          if (sub.path.length > 0) {
            const firstEl = sub.path[0];
            fieldErrors[firstEl] = fieldErrors[firstEl] || [];
            fieldErrors[firstEl].push(mapper(sub));
          } else {
            formErrors.push(mapper(sub));
          }
        }
        return { formErrors, fieldErrors };
      }
      get formErrors() {
        return this.flatten();
      }
    };
    ZodError.create = (issues) => {
      const error = new ZodError(issues);
      return error;
    };
  }
});

// node_modules/zod/v3/locales/en.js
var errorMap, en_default;
var init_en = __esm({
  "node_modules/zod/v3/locales/en.js"() {
    init_ZodError();
    init_util();
    errorMap = (issue, _ctx) => {
      let message;
      switch (issue.code) {
        case ZodIssueCode.invalid_type:
          if (issue.received === ZodParsedType.undefined) {
            message = "Required";
          } else {
            message = `Expected ${issue.expected}, received ${issue.received}`;
          }
          break;
        case ZodIssueCode.invalid_literal:
          message = `Invalid literal value, expected ${JSON.stringify(issue.expected, util.jsonStringifyReplacer)}`;
          break;
        case ZodIssueCode.unrecognized_keys:
          message = `Unrecognized key(s) in object: ${util.joinValues(issue.keys, ", ")}`;
          break;
        case ZodIssueCode.invalid_union:
          message = `Invalid input`;
          break;
        case ZodIssueCode.invalid_union_discriminator:
          message = `Invalid discriminator value. Expected ${util.joinValues(issue.options)}`;
          break;
        case ZodIssueCode.invalid_enum_value:
          message = `Invalid enum value. Expected ${util.joinValues(issue.options)}, received '${issue.received}'`;
          break;
        case ZodIssueCode.invalid_arguments:
          message = `Invalid function arguments`;
          break;
        case ZodIssueCode.invalid_return_type:
          message = `Invalid function return type`;
          break;
        case ZodIssueCode.invalid_date:
          message = `Invalid date`;
          break;
        case ZodIssueCode.invalid_string:
          if (typeof issue.validation === "object") {
            if ("includes" in issue.validation) {
              message = `Invalid input: must include "${issue.validation.includes}"`;
              if (typeof issue.validation.position === "number") {
                message = `${message} at one or more positions greater than or equal to ${issue.validation.position}`;
              }
            } else if ("startsWith" in issue.validation) {
              message = `Invalid input: must start with "${issue.validation.startsWith}"`;
            } else if ("endsWith" in issue.validation) {
              message = `Invalid input: must end with "${issue.validation.endsWith}"`;
            } else {
              util.assertNever(issue.validation);
            }
          } else if (issue.validation !== "regex") {
            message = `Invalid ${issue.validation}`;
          } else {
            message = "Invalid";
          }
          break;
        case ZodIssueCode.too_small:
          if (issue.type === "array")
            message = `Array must contain ${issue.exact ? "exactly" : issue.inclusive ? `at least` : `more than`} ${issue.minimum} element(s)`;
          else if (issue.type === "string")
            message = `String must contain ${issue.exact ? "exactly" : issue.inclusive ? `at least` : `over`} ${issue.minimum} character(s)`;
          else if (issue.type === "number")
            message = `Number must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${issue.minimum}`;
          else if (issue.type === "bigint")
            message = `Number must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${issue.minimum}`;
          else if (issue.type === "date")
            message = `Date must be ${issue.exact ? `exactly equal to ` : issue.inclusive ? `greater than or equal to ` : `greater than `}${new Date(Number(issue.minimum))}`;
          else
            message = "Invalid input";
          break;
        case ZodIssueCode.too_big:
          if (issue.type === "array")
            message = `Array must contain ${issue.exact ? `exactly` : issue.inclusive ? `at most` : `less than`} ${issue.maximum} element(s)`;
          else if (issue.type === "string")
            message = `String must contain ${issue.exact ? `exactly` : issue.inclusive ? `at most` : `under`} ${issue.maximum} character(s)`;
          else if (issue.type === "number")
            message = `Number must be ${issue.exact ? `exactly` : issue.inclusive ? `less than or equal to` : `less than`} ${issue.maximum}`;
          else if (issue.type === "bigint")
            message = `BigInt must be ${issue.exact ? `exactly` : issue.inclusive ? `less than or equal to` : `less than`} ${issue.maximum}`;
          else if (issue.type === "date")
            message = `Date must be ${issue.exact ? `exactly` : issue.inclusive ? `smaller than or equal to` : `smaller than`} ${new Date(Number(issue.maximum))}`;
          else
            message = "Invalid input";
          break;
        case ZodIssueCode.custom:
          message = `Invalid input`;
          break;
        case ZodIssueCode.invalid_intersection_types:
          message = `Intersection results could not be merged`;
          break;
        case ZodIssueCode.not_multiple_of:
          message = `Number must be a multiple of ${issue.multipleOf}`;
          break;
        case ZodIssueCode.not_finite:
          message = "Number must be finite";
          break;
        default:
          message = _ctx.defaultError;
          util.assertNever(issue);
      }
      return { message };
    };
    en_default = errorMap;
  }
});

// node_modules/zod/v3/errors.js
function setErrorMap(map) {
  overrideErrorMap = map;
}
function getErrorMap() {
  return overrideErrorMap;
}
var overrideErrorMap;
var init_errors = __esm({
  "node_modules/zod/v3/errors.js"() {
    init_en();
    overrideErrorMap = en_default;
  }
});

// node_modules/zod/v3/helpers/parseUtil.js
function addIssueToContext(ctx, issueData) {
  const overrideMap = getErrorMap();
  const issue = makeIssue({
    issueData,
    data: ctx.data,
    path: ctx.path,
    errorMaps: [
      ctx.common.contextualErrorMap,
      // contextual error map is first priority
      ctx.schemaErrorMap,
      // then schema-bound map if available
      overrideMap,
      // then global override map
      overrideMap === en_default ? void 0 : en_default
      // then global default map
    ].filter((x) => !!x)
  });
  ctx.common.issues.push(issue);
}
var makeIssue, EMPTY_PATH, ParseStatus, INVALID, DIRTY, OK, isAborted, isDirty, isValid, isAsync;
var init_parseUtil = __esm({
  "node_modules/zod/v3/helpers/parseUtil.js"() {
    init_errors();
    init_en();
    makeIssue = (params) => {
      const { data, path: path9, errorMaps, issueData } = params;
      const fullPath = [...path9, ...issueData.path || []];
      const fullIssue = {
        ...issueData,
        path: fullPath
      };
      if (issueData.message !== void 0) {
        return {
          ...issueData,
          path: fullPath,
          message: issueData.message
        };
      }
      let errorMessage = "";
      const maps = errorMaps.filter((m) => !!m).slice().reverse();
      for (const map of maps) {
        errorMessage = map(fullIssue, { data, defaultError: errorMessage }).message;
      }
      return {
        ...issueData,
        path: fullPath,
        message: errorMessage
      };
    };
    EMPTY_PATH = [];
    ParseStatus = class _ParseStatus {
      constructor() {
        this.value = "valid";
      }
      dirty() {
        if (this.value === "valid")
          this.value = "dirty";
      }
      abort() {
        if (this.value !== "aborted")
          this.value = "aborted";
      }
      static mergeArray(status, results) {
        const arrayValue = [];
        for (const s of results) {
          if (s.status === "aborted")
            return INVALID;
          if (s.status === "dirty")
            status.dirty();
          arrayValue.push(s.value);
        }
        return { status: status.value, value: arrayValue };
      }
      static async mergeObjectAsync(status, pairs) {
        const syncPairs = [];
        for (const pair of pairs) {
          const key2 = await pair.key;
          const value = await pair.value;
          syncPairs.push({
            key: key2,
            value
          });
        }
        return _ParseStatus.mergeObjectSync(status, syncPairs);
      }
      static mergeObjectSync(status, pairs) {
        const finalObject = {};
        for (const pair of pairs) {
          const { key: key2, value } = pair;
          if (key2.status === "aborted")
            return INVALID;
          if (value.status === "aborted")
            return INVALID;
          if (key2.status === "dirty")
            status.dirty();
          if (value.status === "dirty")
            status.dirty();
          if (key2.value !== "__proto__" && (typeof value.value !== "undefined" || pair.alwaysSet)) {
            finalObject[key2.value] = value.value;
          }
        }
        return { status: status.value, value: finalObject };
      }
    };
    INVALID = Object.freeze({
      status: "aborted"
    });
    DIRTY = (value) => ({ status: "dirty", value });
    OK = (value) => ({ status: "valid", value });
    isAborted = (x) => x.status === "aborted";
    isDirty = (x) => x.status === "dirty";
    isValid = (x) => x.status === "valid";
    isAsync = (x) => typeof Promise !== "undefined" && x instanceof Promise;
  }
});

// node_modules/zod/v3/helpers/typeAliases.js
var init_typeAliases = __esm({
  "node_modules/zod/v3/helpers/typeAliases.js"() {
  }
});

// node_modules/zod/v3/helpers/errorUtil.js
var errorUtil;
var init_errorUtil = __esm({
  "node_modules/zod/v3/helpers/errorUtil.js"() {
    (function(errorUtil2) {
      errorUtil2.errToObj = (message) => typeof message === "string" ? { message } : message || {};
      errorUtil2.toString = (message) => typeof message === "string" ? message : message?.message;
    })(errorUtil || (errorUtil = {}));
  }
});

// node_modules/zod/v3/types.js
function processCreateParams(params) {
  if (!params)
    return {};
  const { errorMap: errorMap2, invalid_type_error, required_error, description } = params;
  if (errorMap2 && (invalid_type_error || required_error)) {
    throw new Error(`Can't use "invalid_type_error" or "required_error" in conjunction with custom error map.`);
  }
  if (errorMap2)
    return { errorMap: errorMap2, description };
  const customMap = (iss, ctx) => {
    const { message } = params;
    if (iss.code === "invalid_enum_value") {
      return { message: message ?? ctx.defaultError };
    }
    if (typeof ctx.data === "undefined") {
      return { message: message ?? required_error ?? ctx.defaultError };
    }
    if (iss.code !== "invalid_type")
      return { message: ctx.defaultError };
    return { message: message ?? invalid_type_error ?? ctx.defaultError };
  };
  return { errorMap: customMap, description };
}
function timeRegexSource(args) {
  let secondsRegexSource = `[0-5]\\d`;
  if (args.precision) {
    secondsRegexSource = `${secondsRegexSource}\\.\\d{${args.precision}}`;
  } else if (args.precision == null) {
    secondsRegexSource = `${secondsRegexSource}(\\.\\d+)?`;
  }
  const secondsQuantifier = args.precision ? "+" : "?";
  return `([01]\\d|2[0-3]):[0-5]\\d(:${secondsRegexSource})${secondsQuantifier}`;
}
function timeRegex(args) {
  return new RegExp(`^${timeRegexSource(args)}$`);
}
function datetimeRegex(args) {
  let regex = `${dateRegexSource}T${timeRegexSource(args)}`;
  const opts = [];
  opts.push(args.local ? `Z?` : `Z`);
  if (args.offset)
    opts.push(`([+-]\\d{2}:?\\d{2})`);
  regex = `${regex}(${opts.join("|")})`;
  return new RegExp(`^${regex}$`);
}
function isValidIP(ip, version) {
  if ((version === "v4" || !version) && ipv4Regex.test(ip)) {
    return true;
  }
  if ((version === "v6" || !version) && ipv6Regex.test(ip)) {
    return true;
  }
  return false;
}
function isValidJWT(jwt, alg) {
  if (!jwtRegex.test(jwt))
    return false;
  try {
    const [header] = jwt.split(".");
    if (!header)
      return false;
    const base64 = header.replace(/-/g, "+").replace(/_/g, "/").padEnd(header.length + (4 - header.length % 4) % 4, "=");
    const decoded = JSON.parse(atob(base64));
    if (typeof decoded !== "object" || decoded === null)
      return false;
    if ("typ" in decoded && decoded?.typ !== "JWT")
      return false;
    if (!decoded.alg)
      return false;
    if (alg && decoded.alg !== alg)
      return false;
    return true;
  } catch {
    return false;
  }
}
function isValidCidr(ip, version) {
  if ((version === "v4" || !version) && ipv4CidrRegex.test(ip)) {
    return true;
  }
  if ((version === "v6" || !version) && ipv6CidrRegex.test(ip)) {
    return true;
  }
  return false;
}
function floatSafeRemainder(val, step) {
  const valDecCount = (val.toString().split(".")[1] || "").length;
  const stepDecCount = (step.toString().split(".")[1] || "").length;
  const decCount = valDecCount > stepDecCount ? valDecCount : stepDecCount;
  const valInt = Number.parseInt(val.toFixed(decCount).replace(".", ""));
  const stepInt = Number.parseInt(step.toFixed(decCount).replace(".", ""));
  return valInt % stepInt / 10 ** decCount;
}
function deepPartialify(schema) {
  if (schema instanceof ZodObject) {
    const newShape = {};
    for (const key2 in schema.shape) {
      const fieldSchema = schema.shape[key2];
      newShape[key2] = ZodOptional.create(deepPartialify(fieldSchema));
    }
    return new ZodObject({
      ...schema._def,
      shape: () => newShape
    });
  } else if (schema instanceof ZodArray) {
    return new ZodArray({
      ...schema._def,
      type: deepPartialify(schema.element)
    });
  } else if (schema instanceof ZodOptional) {
    return ZodOptional.create(deepPartialify(schema.unwrap()));
  } else if (schema instanceof ZodNullable) {
    return ZodNullable.create(deepPartialify(schema.unwrap()));
  } else if (schema instanceof ZodTuple) {
    return ZodTuple.create(schema.items.map((item) => deepPartialify(item)));
  } else {
    return schema;
  }
}
function mergeValues(a, b) {
  const aType = getParsedType(a);
  const bType = getParsedType(b);
  if (a === b) {
    return { valid: true, data: a };
  } else if (aType === ZodParsedType.object && bType === ZodParsedType.object) {
    const bKeys = util.objectKeys(b);
    const sharedKeys = util.objectKeys(a).filter((key2) => bKeys.indexOf(key2) !== -1);
    const newObj = { ...a, ...b };
    for (const key2 of sharedKeys) {
      const sharedValue = mergeValues(a[key2], b[key2]);
      if (!sharedValue.valid) {
        return { valid: false };
      }
      newObj[key2] = sharedValue.data;
    }
    return { valid: true, data: newObj };
  } else if (aType === ZodParsedType.array && bType === ZodParsedType.array) {
    if (a.length !== b.length) {
      return { valid: false };
    }
    const newArray = [];
    for (let index = 0; index < a.length; index++) {
      const itemA = a[index];
      const itemB = b[index];
      const sharedValue = mergeValues(itemA, itemB);
      if (!sharedValue.valid) {
        return { valid: false };
      }
      newArray.push(sharedValue.data);
    }
    return { valid: true, data: newArray };
  } else if (aType === ZodParsedType.date && bType === ZodParsedType.date && +a === +b) {
    return { valid: true, data: a };
  } else {
    return { valid: false };
  }
}
function createZodEnum(values, params) {
  return new ZodEnum({
    values,
    typeName: ZodFirstPartyTypeKind.ZodEnum,
    ...processCreateParams(params)
  });
}
function cleanParams(params, data) {
  const p = typeof params === "function" ? params(data) : typeof params === "string" ? { message: params } : params;
  const p2 = typeof p === "string" ? { message: p } : p;
  return p2;
}
function custom(check, _params = {}, fatal) {
  if (check)
    return ZodAny.create().superRefine((data, ctx) => {
      const r = check(data);
      if (r instanceof Promise) {
        return r.then((r2) => {
          if (!r2) {
            const params = cleanParams(_params, data);
            const _fatal = params.fatal ?? fatal ?? true;
            ctx.addIssue({ code: "custom", ...params, fatal: _fatal });
          }
        });
      }
      if (!r) {
        const params = cleanParams(_params, data);
        const _fatal = params.fatal ?? fatal ?? true;
        ctx.addIssue({ code: "custom", ...params, fatal: _fatal });
      }
      return;
    });
  return ZodAny.create();
}
var ParseInputLazyPath, handleResult, ZodType, cuidRegex, cuid2Regex, ulidRegex, uuidRegex, nanoidRegex, jwtRegex, durationRegex, emailRegex, _emojiRegex, emojiRegex, ipv4Regex, ipv4CidrRegex, ipv6Regex, ipv6CidrRegex, base64Regex, base64urlRegex, dateRegexSource, dateRegex, ZodString, ZodNumber, ZodBigInt, ZodBoolean, ZodDate, ZodSymbol, ZodUndefined, ZodNull, ZodAny, ZodUnknown, ZodNever, ZodVoid, ZodArray, ZodObject, ZodUnion, getDiscriminator, ZodDiscriminatedUnion, ZodIntersection, ZodTuple, ZodRecord, ZodMap, ZodSet, ZodFunction, ZodLazy, ZodLiteral, ZodEnum, ZodNativeEnum, ZodPromise, ZodEffects, ZodOptional, ZodNullable, ZodDefault, ZodCatch, ZodNaN, BRAND, ZodBranded, ZodPipeline, ZodReadonly, late, ZodFirstPartyTypeKind, instanceOfType, stringType, numberType, nanType, bigIntType, booleanType, dateType, symbolType, undefinedType, nullType, anyType, unknownType, neverType, voidType, arrayType, objectType, strictObjectType, unionType, discriminatedUnionType, intersectionType, tupleType, recordType, mapType, setType, functionType, lazyType, literalType, enumType, nativeEnumType, promiseType, effectsType, optionalType, nullableType, preprocessType, pipelineType, ostring, onumber, oboolean, coerce, NEVER;
var init_types = __esm({
  "node_modules/zod/v3/types.js"() {
    init_ZodError();
    init_errors();
    init_errorUtil();
    init_parseUtil();
    init_util();
    ParseInputLazyPath = class {
      constructor(parent, value, path9, key2) {
        this._cachedPath = [];
        this.parent = parent;
        this.data = value;
        this._path = path9;
        this._key = key2;
      }
      get path() {
        if (!this._cachedPath.length) {
          if (Array.isArray(this._key)) {
            this._cachedPath.push(...this._path, ...this._key);
          } else {
            this._cachedPath.push(...this._path, this._key);
          }
        }
        return this._cachedPath;
      }
    };
    handleResult = (ctx, result) => {
      if (isValid(result)) {
        return { success: true, data: result.value };
      } else {
        if (!ctx.common.issues.length) {
          throw new Error("Validation failed but no issues detected.");
        }
        return {
          success: false,
          get error() {
            if (this._error)
              return this._error;
            const error = new ZodError(ctx.common.issues);
            this._error = error;
            return this._error;
          }
        };
      }
    };
    ZodType = class {
      get description() {
        return this._def.description;
      }
      _getType(input) {
        return getParsedType(input.data);
      }
      _getOrReturnCtx(input, ctx) {
        return ctx || {
          common: input.parent.common,
          data: input.data,
          parsedType: getParsedType(input.data),
          schemaErrorMap: this._def.errorMap,
          path: input.path,
          parent: input.parent
        };
      }
      _processInputParams(input) {
        return {
          status: new ParseStatus(),
          ctx: {
            common: input.parent.common,
            data: input.data,
            parsedType: getParsedType(input.data),
            schemaErrorMap: this._def.errorMap,
            path: input.path,
            parent: input.parent
          }
        };
      }
      _parseSync(input) {
        const result = this._parse(input);
        if (isAsync(result)) {
          throw new Error("Synchronous parse encountered promise.");
        }
        return result;
      }
      _parseAsync(input) {
        const result = this._parse(input);
        return Promise.resolve(result);
      }
      parse(data, params) {
        const result = this.safeParse(data, params);
        if (result.success)
          return result.data;
        throw result.error;
      }
      safeParse(data, params) {
        const ctx = {
          common: {
            issues: [],
            async: params?.async ?? false,
            contextualErrorMap: params?.errorMap
          },
          path: params?.path || [],
          schemaErrorMap: this._def.errorMap,
          parent: null,
          data,
          parsedType: getParsedType(data)
        };
        const result = this._parseSync({ data, path: ctx.path, parent: ctx });
        return handleResult(ctx, result);
      }
      "~validate"(data) {
        const ctx = {
          common: {
            issues: [],
            async: !!this["~standard"].async
          },
          path: [],
          schemaErrorMap: this._def.errorMap,
          parent: null,
          data,
          parsedType: getParsedType(data)
        };
        if (!this["~standard"].async) {
          try {
            const result = this._parseSync({ data, path: [], parent: ctx });
            return isValid(result) ? {
              value: result.value
            } : {
              issues: ctx.common.issues
            };
          } catch (err) {
            if (err?.message?.toLowerCase()?.includes("encountered")) {
              this["~standard"].async = true;
            }
            ctx.common = {
              issues: [],
              async: true
            };
          }
        }
        return this._parseAsync({ data, path: [], parent: ctx }).then((result) => isValid(result) ? {
          value: result.value
        } : {
          issues: ctx.common.issues
        });
      }
      async parseAsync(data, params) {
        const result = await this.safeParseAsync(data, params);
        if (result.success)
          return result.data;
        throw result.error;
      }
      async safeParseAsync(data, params) {
        const ctx = {
          common: {
            issues: [],
            contextualErrorMap: params?.errorMap,
            async: true
          },
          path: params?.path || [],
          schemaErrorMap: this._def.errorMap,
          parent: null,
          data,
          parsedType: getParsedType(data)
        };
        const maybeAsyncResult = this._parse({ data, path: ctx.path, parent: ctx });
        const result = await (isAsync(maybeAsyncResult) ? maybeAsyncResult : Promise.resolve(maybeAsyncResult));
        return handleResult(ctx, result);
      }
      refine(check, message) {
        const getIssueProperties = (val) => {
          if (typeof message === "string" || typeof message === "undefined") {
            return { message };
          } else if (typeof message === "function") {
            return message(val);
          } else {
            return message;
          }
        };
        return this._refinement((val, ctx) => {
          const result = check(val);
          const setError = () => ctx.addIssue({
            code: ZodIssueCode.custom,
            ...getIssueProperties(val)
          });
          if (typeof Promise !== "undefined" && result instanceof Promise) {
            return result.then((data) => {
              if (!data) {
                setError();
                return false;
              } else {
                return true;
              }
            });
          }
          if (!result) {
            setError();
            return false;
          } else {
            return true;
          }
        });
      }
      refinement(check, refinementData) {
        return this._refinement((val, ctx) => {
          if (!check(val)) {
            ctx.addIssue(typeof refinementData === "function" ? refinementData(val, ctx) : refinementData);
            return false;
          } else {
            return true;
          }
        });
      }
      _refinement(refinement) {
        return new ZodEffects({
          schema: this,
          typeName: ZodFirstPartyTypeKind.ZodEffects,
          effect: { type: "refinement", refinement }
        });
      }
      superRefine(refinement) {
        return this._refinement(refinement);
      }
      constructor(def) {
        this.spa = this.safeParseAsync;
        this._def = def;
        this.parse = this.parse.bind(this);
        this.safeParse = this.safeParse.bind(this);
        this.parseAsync = this.parseAsync.bind(this);
        this.safeParseAsync = this.safeParseAsync.bind(this);
        this.spa = this.spa.bind(this);
        this.refine = this.refine.bind(this);
        this.refinement = this.refinement.bind(this);
        this.superRefine = this.superRefine.bind(this);
        this.optional = this.optional.bind(this);
        this.nullable = this.nullable.bind(this);
        this.nullish = this.nullish.bind(this);
        this.array = this.array.bind(this);
        this.promise = this.promise.bind(this);
        this.or = this.or.bind(this);
        this.and = this.and.bind(this);
        this.transform = this.transform.bind(this);
        this.brand = this.brand.bind(this);
        this.default = this.default.bind(this);
        this.catch = this.catch.bind(this);
        this.describe = this.describe.bind(this);
        this.pipe = this.pipe.bind(this);
        this.readonly = this.readonly.bind(this);
        this.isNullable = this.isNullable.bind(this);
        this.isOptional = this.isOptional.bind(this);
        this["~standard"] = {
          version: 1,
          vendor: "zod",
          validate: (data) => this["~validate"](data)
        };
      }
      optional() {
        return ZodOptional.create(this, this._def);
      }
      nullable() {
        return ZodNullable.create(this, this._def);
      }
      nullish() {
        return this.nullable().optional();
      }
      array() {
        return ZodArray.create(this);
      }
      promise() {
        return ZodPromise.create(this, this._def);
      }
      or(option) {
        return ZodUnion.create([this, option], this._def);
      }
      and(incoming) {
        return ZodIntersection.create(this, incoming, this._def);
      }
      transform(transform) {
        return new ZodEffects({
          ...processCreateParams(this._def),
          schema: this,
          typeName: ZodFirstPartyTypeKind.ZodEffects,
          effect: { type: "transform", transform }
        });
      }
      default(def) {
        const defaultValueFunc = typeof def === "function" ? def : () => def;
        return new ZodDefault({
          ...processCreateParams(this._def),
          innerType: this,
          defaultValue: defaultValueFunc,
          typeName: ZodFirstPartyTypeKind.ZodDefault
        });
      }
      brand() {
        return new ZodBranded({
          typeName: ZodFirstPartyTypeKind.ZodBranded,
          type: this,
          ...processCreateParams(this._def)
        });
      }
      catch(def) {
        const catchValueFunc = typeof def === "function" ? def : () => def;
        return new ZodCatch({
          ...processCreateParams(this._def),
          innerType: this,
          catchValue: catchValueFunc,
          typeName: ZodFirstPartyTypeKind.ZodCatch
        });
      }
      describe(description) {
        const This = this.constructor;
        return new This({
          ...this._def,
          description
        });
      }
      pipe(target) {
        return ZodPipeline.create(this, target);
      }
      readonly() {
        return ZodReadonly.create(this);
      }
      isOptional() {
        return this.safeParse(void 0).success;
      }
      isNullable() {
        return this.safeParse(null).success;
      }
    };
    cuidRegex = /^c[^\s-]{8,}$/i;
    cuid2Regex = /^[0-9a-z]+$/;
    ulidRegex = /^[0-9A-HJKMNP-TV-Z]{26}$/i;
    uuidRegex = /^[0-9a-fA-F]{8}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{4}\b-[0-9a-fA-F]{12}$/i;
    nanoidRegex = /^[a-z0-9_-]{21}$/i;
    jwtRegex = /^[A-Za-z0-9-_]+\.[A-Za-z0-9-_]+\.[A-Za-z0-9-_]*$/;
    durationRegex = /^[-+]?P(?!$)(?:(?:[-+]?\d+Y)|(?:[-+]?\d+[.,]\d+Y$))?(?:(?:[-+]?\d+M)|(?:[-+]?\d+[.,]\d+M$))?(?:(?:[-+]?\d+W)|(?:[-+]?\d+[.,]\d+W$))?(?:(?:[-+]?\d+D)|(?:[-+]?\d+[.,]\d+D$))?(?:T(?=[\d+-])(?:(?:[-+]?\d+H)|(?:[-+]?\d+[.,]\d+H$))?(?:(?:[-+]?\d+M)|(?:[-+]?\d+[.,]\d+M$))?(?:[-+]?\d+(?:[.,]\d+)?S)?)??$/;
    emailRegex = /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-\.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9\-]*\.)+[A-Z]{2,}$/i;
    _emojiRegex = `^(\\p{Extended_Pictographic}|\\p{Emoji_Component})+$`;
    ipv4Regex = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])$/;
    ipv4CidrRegex = /^(?:(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\.){3}(?:25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9][0-9]|[0-9])\/(3[0-2]|[12]?[0-9])$/;
    ipv6Regex = /^(([0-9a-fA-F]{1,4}:){7,7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:)|fe80:(:[0-9a-fA-F]{0,4}){0,4}%[0-9a-zA-Z]{1,}|::(ffff(:0{1,4}){0,1}:){0,1}((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])|([0-9a-fA-F]{1,4}:){1,4}:((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9]))$/;
    ipv6CidrRegex = /^(([0-9a-fA-F]{1,4}:){7,7}[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,7}:|([0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|([0-9a-fA-F]{1,4}:){1,5}(:[0-9a-fA-F]{1,4}){1,2}|([0-9a-fA-F]{1,4}:){1,4}(:[0-9a-fA-F]{1,4}){1,3}|([0-9a-fA-F]{1,4}:){1,3}(:[0-9a-fA-F]{1,4}){1,4}|([0-9a-fA-F]{1,4}:){1,2}(:[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:((:[0-9a-fA-F]{1,4}){1,6})|:((:[0-9a-fA-F]{1,4}){1,7}|:)|fe80:(:[0-9a-fA-F]{0,4}){0,4}%[0-9a-zA-Z]{1,}|::(ffff(:0{1,4}){0,1}:){0,1}((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])|([0-9a-fA-F]{1,4}:){1,4}:((25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9])\.){3,3}(25[0-5]|(2[0-4]|1{0,1}[0-9]){0,1}[0-9]))\/(12[0-8]|1[01][0-9]|[1-9]?[0-9])$/;
    base64Regex = /^([0-9a-zA-Z+/]{4})*(([0-9a-zA-Z+/]{2}==)|([0-9a-zA-Z+/]{3}=))?$/;
    base64urlRegex = /^([0-9a-zA-Z-_]{4})*(([0-9a-zA-Z-_]{2}(==)?)|([0-9a-zA-Z-_]{3}(=)?))?$/;
    dateRegexSource = `((\\d\\d[2468][048]|\\d\\d[13579][26]|\\d\\d0[48]|[02468][048]00|[13579][26]00)-02-29|\\d{4}-((0[13578]|1[02])-(0[1-9]|[12]\\d|3[01])|(0[469]|11)-(0[1-9]|[12]\\d|30)|(02)-(0[1-9]|1\\d|2[0-8])))`;
    dateRegex = new RegExp(`^${dateRegexSource}$`);
    ZodString = class _ZodString extends ZodType {
      _parse(input) {
        if (this._def.coerce) {
          input.data = String(input.data);
        }
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.string) {
          const ctx2 = this._getOrReturnCtx(input);
          addIssueToContext(ctx2, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.string,
            received: ctx2.parsedType
          });
          return INVALID;
        }
        const status = new ParseStatus();
        let ctx = void 0;
        for (const check of this._def.checks) {
          if (check.kind === "min") {
            if (input.data.length < check.value) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.too_small,
                minimum: check.value,
                type: "string",
                inclusive: true,
                exact: false,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "max") {
            if (input.data.length > check.value) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.too_big,
                maximum: check.value,
                type: "string",
                inclusive: true,
                exact: false,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "length") {
            const tooBig = input.data.length > check.value;
            const tooSmall = input.data.length < check.value;
            if (tooBig || tooSmall) {
              ctx = this._getOrReturnCtx(input, ctx);
              if (tooBig) {
                addIssueToContext(ctx, {
                  code: ZodIssueCode.too_big,
                  maximum: check.value,
                  type: "string",
                  inclusive: true,
                  exact: true,
                  message: check.message
                });
              } else if (tooSmall) {
                addIssueToContext(ctx, {
                  code: ZodIssueCode.too_small,
                  minimum: check.value,
                  type: "string",
                  inclusive: true,
                  exact: true,
                  message: check.message
                });
              }
              status.dirty();
            }
          } else if (check.kind === "email") {
            if (!emailRegex.test(input.data)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                validation: "email",
                code: ZodIssueCode.invalid_string,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "emoji") {
            if (!emojiRegex) {
              emojiRegex = new RegExp(_emojiRegex, "u");
            }
            if (!emojiRegex.test(input.data)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                validation: "emoji",
                code: ZodIssueCode.invalid_string,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "uuid") {
            if (!uuidRegex.test(input.data)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                validation: "uuid",
                code: ZodIssueCode.invalid_string,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "nanoid") {
            if (!nanoidRegex.test(input.data)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                validation: "nanoid",
                code: ZodIssueCode.invalid_string,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "cuid") {
            if (!cuidRegex.test(input.data)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                validation: "cuid",
                code: ZodIssueCode.invalid_string,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "cuid2") {
            if (!cuid2Regex.test(input.data)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                validation: "cuid2",
                code: ZodIssueCode.invalid_string,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "ulid") {
            if (!ulidRegex.test(input.data)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                validation: "ulid",
                code: ZodIssueCode.invalid_string,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "url") {
            try {
              new URL(input.data);
            } catch {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                validation: "url",
                code: ZodIssueCode.invalid_string,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "regex") {
            check.regex.lastIndex = 0;
            const testResult = check.regex.test(input.data);
            if (!testResult) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                validation: "regex",
                code: ZodIssueCode.invalid_string,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "trim") {
            input.data = input.data.trim();
          } else if (check.kind === "includes") {
            if (!input.data.includes(check.value, check.position)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_string,
                validation: { includes: check.value, position: check.position },
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "toLowerCase") {
            input.data = input.data.toLowerCase();
          } else if (check.kind === "toUpperCase") {
            input.data = input.data.toUpperCase();
          } else if (check.kind === "startsWith") {
            if (!input.data.startsWith(check.value)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_string,
                validation: { startsWith: check.value },
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "endsWith") {
            if (!input.data.endsWith(check.value)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_string,
                validation: { endsWith: check.value },
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "datetime") {
            const regex = datetimeRegex(check);
            if (!regex.test(input.data)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_string,
                validation: "datetime",
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "date") {
            const regex = dateRegex;
            if (!regex.test(input.data)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_string,
                validation: "date",
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "time") {
            const regex = timeRegex(check);
            if (!regex.test(input.data)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_string,
                validation: "time",
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "duration") {
            if (!durationRegex.test(input.data)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                validation: "duration",
                code: ZodIssueCode.invalid_string,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "ip") {
            if (!isValidIP(input.data, check.version)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                validation: "ip",
                code: ZodIssueCode.invalid_string,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "jwt") {
            if (!isValidJWT(input.data, check.alg)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                validation: "jwt",
                code: ZodIssueCode.invalid_string,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "cidr") {
            if (!isValidCidr(input.data, check.version)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                validation: "cidr",
                code: ZodIssueCode.invalid_string,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "base64") {
            if (!base64Regex.test(input.data)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                validation: "base64",
                code: ZodIssueCode.invalid_string,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "base64url") {
            if (!base64urlRegex.test(input.data)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                validation: "base64url",
                code: ZodIssueCode.invalid_string,
                message: check.message
              });
              status.dirty();
            }
          } else {
            util.assertNever(check);
          }
        }
        return { status: status.value, value: input.data };
      }
      _regex(regex, validation, message) {
        return this.refinement((data) => regex.test(data), {
          validation,
          code: ZodIssueCode.invalid_string,
          ...errorUtil.errToObj(message)
        });
      }
      _addCheck(check) {
        return new _ZodString({
          ...this._def,
          checks: [...this._def.checks, check]
        });
      }
      email(message) {
        return this._addCheck({ kind: "email", ...errorUtil.errToObj(message) });
      }
      url(message) {
        return this._addCheck({ kind: "url", ...errorUtil.errToObj(message) });
      }
      emoji(message) {
        return this._addCheck({ kind: "emoji", ...errorUtil.errToObj(message) });
      }
      uuid(message) {
        return this._addCheck({ kind: "uuid", ...errorUtil.errToObj(message) });
      }
      nanoid(message) {
        return this._addCheck({ kind: "nanoid", ...errorUtil.errToObj(message) });
      }
      cuid(message) {
        return this._addCheck({ kind: "cuid", ...errorUtil.errToObj(message) });
      }
      cuid2(message) {
        return this._addCheck({ kind: "cuid2", ...errorUtil.errToObj(message) });
      }
      ulid(message) {
        return this._addCheck({ kind: "ulid", ...errorUtil.errToObj(message) });
      }
      base64(message) {
        return this._addCheck({ kind: "base64", ...errorUtil.errToObj(message) });
      }
      base64url(message) {
        return this._addCheck({
          kind: "base64url",
          ...errorUtil.errToObj(message)
        });
      }
      jwt(options2) {
        return this._addCheck({ kind: "jwt", ...errorUtil.errToObj(options2) });
      }
      ip(options2) {
        return this._addCheck({ kind: "ip", ...errorUtil.errToObj(options2) });
      }
      cidr(options2) {
        return this._addCheck({ kind: "cidr", ...errorUtil.errToObj(options2) });
      }
      datetime(options2) {
        if (typeof options2 === "string") {
          return this._addCheck({
            kind: "datetime",
            precision: null,
            offset: false,
            local: false,
            message: options2
          });
        }
        return this._addCheck({
          kind: "datetime",
          precision: typeof options2?.precision === "undefined" ? null : options2?.precision,
          offset: options2?.offset ?? false,
          local: options2?.local ?? false,
          ...errorUtil.errToObj(options2?.message)
        });
      }
      date(message) {
        return this._addCheck({ kind: "date", message });
      }
      time(options2) {
        if (typeof options2 === "string") {
          return this._addCheck({
            kind: "time",
            precision: null,
            message: options2
          });
        }
        return this._addCheck({
          kind: "time",
          precision: typeof options2?.precision === "undefined" ? null : options2?.precision,
          ...errorUtil.errToObj(options2?.message)
        });
      }
      duration(message) {
        return this._addCheck({ kind: "duration", ...errorUtil.errToObj(message) });
      }
      regex(regex, message) {
        return this._addCheck({
          kind: "regex",
          regex,
          ...errorUtil.errToObj(message)
        });
      }
      includes(value, options2) {
        return this._addCheck({
          kind: "includes",
          value,
          position: options2?.position,
          ...errorUtil.errToObj(options2?.message)
        });
      }
      startsWith(value, message) {
        return this._addCheck({
          kind: "startsWith",
          value,
          ...errorUtil.errToObj(message)
        });
      }
      endsWith(value, message) {
        return this._addCheck({
          kind: "endsWith",
          value,
          ...errorUtil.errToObj(message)
        });
      }
      min(minLength, message) {
        return this._addCheck({
          kind: "min",
          value: minLength,
          ...errorUtil.errToObj(message)
        });
      }
      max(maxLength, message) {
        return this._addCheck({
          kind: "max",
          value: maxLength,
          ...errorUtil.errToObj(message)
        });
      }
      length(len, message) {
        return this._addCheck({
          kind: "length",
          value: len,
          ...errorUtil.errToObj(message)
        });
      }
      /**
       * Equivalent to `.min(1)`
       */
      nonempty(message) {
        return this.min(1, errorUtil.errToObj(message));
      }
      trim() {
        return new _ZodString({
          ...this._def,
          checks: [...this._def.checks, { kind: "trim" }]
        });
      }
      toLowerCase() {
        return new _ZodString({
          ...this._def,
          checks: [...this._def.checks, { kind: "toLowerCase" }]
        });
      }
      toUpperCase() {
        return new _ZodString({
          ...this._def,
          checks: [...this._def.checks, { kind: "toUpperCase" }]
        });
      }
      get isDatetime() {
        return !!this._def.checks.find((ch) => ch.kind === "datetime");
      }
      get isDate() {
        return !!this._def.checks.find((ch) => ch.kind === "date");
      }
      get isTime() {
        return !!this._def.checks.find((ch) => ch.kind === "time");
      }
      get isDuration() {
        return !!this._def.checks.find((ch) => ch.kind === "duration");
      }
      get isEmail() {
        return !!this._def.checks.find((ch) => ch.kind === "email");
      }
      get isURL() {
        return !!this._def.checks.find((ch) => ch.kind === "url");
      }
      get isEmoji() {
        return !!this._def.checks.find((ch) => ch.kind === "emoji");
      }
      get isUUID() {
        return !!this._def.checks.find((ch) => ch.kind === "uuid");
      }
      get isNANOID() {
        return !!this._def.checks.find((ch) => ch.kind === "nanoid");
      }
      get isCUID() {
        return !!this._def.checks.find((ch) => ch.kind === "cuid");
      }
      get isCUID2() {
        return !!this._def.checks.find((ch) => ch.kind === "cuid2");
      }
      get isULID() {
        return !!this._def.checks.find((ch) => ch.kind === "ulid");
      }
      get isIP() {
        return !!this._def.checks.find((ch) => ch.kind === "ip");
      }
      get isCIDR() {
        return !!this._def.checks.find((ch) => ch.kind === "cidr");
      }
      get isBase64() {
        return !!this._def.checks.find((ch) => ch.kind === "base64");
      }
      get isBase64url() {
        return !!this._def.checks.find((ch) => ch.kind === "base64url");
      }
      get minLength() {
        let min = null;
        for (const ch of this._def.checks) {
          if (ch.kind === "min") {
            if (min === null || ch.value > min)
              min = ch.value;
          }
        }
        return min;
      }
      get maxLength() {
        let max = null;
        for (const ch of this._def.checks) {
          if (ch.kind === "max") {
            if (max === null || ch.value < max)
              max = ch.value;
          }
        }
        return max;
      }
    };
    ZodString.create = (params) => {
      return new ZodString({
        checks: [],
        typeName: ZodFirstPartyTypeKind.ZodString,
        coerce: params?.coerce ?? false,
        ...processCreateParams(params)
      });
    };
    ZodNumber = class _ZodNumber extends ZodType {
      constructor() {
        super(...arguments);
        this.min = this.gte;
        this.max = this.lte;
        this.step = this.multipleOf;
      }
      _parse(input) {
        if (this._def.coerce) {
          input.data = Number(input.data);
        }
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.number) {
          const ctx2 = this._getOrReturnCtx(input);
          addIssueToContext(ctx2, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.number,
            received: ctx2.parsedType
          });
          return INVALID;
        }
        let ctx = void 0;
        const status = new ParseStatus();
        for (const check of this._def.checks) {
          if (check.kind === "int") {
            if (!util.isInteger(input.data)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.invalid_type,
                expected: "integer",
                received: "float",
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "min") {
            const tooSmall = check.inclusive ? input.data < check.value : input.data <= check.value;
            if (tooSmall) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.too_small,
                minimum: check.value,
                type: "number",
                inclusive: check.inclusive,
                exact: false,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "max") {
            const tooBig = check.inclusive ? input.data > check.value : input.data >= check.value;
            if (tooBig) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.too_big,
                maximum: check.value,
                type: "number",
                inclusive: check.inclusive,
                exact: false,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "multipleOf") {
            if (floatSafeRemainder(input.data, check.value) !== 0) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.not_multiple_of,
                multipleOf: check.value,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "finite") {
            if (!Number.isFinite(input.data)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.not_finite,
                message: check.message
              });
              status.dirty();
            }
          } else {
            util.assertNever(check);
          }
        }
        return { status: status.value, value: input.data };
      }
      gte(value, message) {
        return this.setLimit("min", value, true, errorUtil.toString(message));
      }
      gt(value, message) {
        return this.setLimit("min", value, false, errorUtil.toString(message));
      }
      lte(value, message) {
        return this.setLimit("max", value, true, errorUtil.toString(message));
      }
      lt(value, message) {
        return this.setLimit("max", value, false, errorUtil.toString(message));
      }
      setLimit(kind, value, inclusive, message) {
        return new _ZodNumber({
          ...this._def,
          checks: [
            ...this._def.checks,
            {
              kind,
              value,
              inclusive,
              message: errorUtil.toString(message)
            }
          ]
        });
      }
      _addCheck(check) {
        return new _ZodNumber({
          ...this._def,
          checks: [...this._def.checks, check]
        });
      }
      int(message) {
        return this._addCheck({
          kind: "int",
          message: errorUtil.toString(message)
        });
      }
      positive(message) {
        return this._addCheck({
          kind: "min",
          value: 0,
          inclusive: false,
          message: errorUtil.toString(message)
        });
      }
      negative(message) {
        return this._addCheck({
          kind: "max",
          value: 0,
          inclusive: false,
          message: errorUtil.toString(message)
        });
      }
      nonpositive(message) {
        return this._addCheck({
          kind: "max",
          value: 0,
          inclusive: true,
          message: errorUtil.toString(message)
        });
      }
      nonnegative(message) {
        return this._addCheck({
          kind: "min",
          value: 0,
          inclusive: true,
          message: errorUtil.toString(message)
        });
      }
      multipleOf(value, message) {
        return this._addCheck({
          kind: "multipleOf",
          value,
          message: errorUtil.toString(message)
        });
      }
      finite(message) {
        return this._addCheck({
          kind: "finite",
          message: errorUtil.toString(message)
        });
      }
      safe(message) {
        return this._addCheck({
          kind: "min",
          inclusive: true,
          value: Number.MIN_SAFE_INTEGER,
          message: errorUtil.toString(message)
        })._addCheck({
          kind: "max",
          inclusive: true,
          value: Number.MAX_SAFE_INTEGER,
          message: errorUtil.toString(message)
        });
      }
      get minValue() {
        let min = null;
        for (const ch of this._def.checks) {
          if (ch.kind === "min") {
            if (min === null || ch.value > min)
              min = ch.value;
          }
        }
        return min;
      }
      get maxValue() {
        let max = null;
        for (const ch of this._def.checks) {
          if (ch.kind === "max") {
            if (max === null || ch.value < max)
              max = ch.value;
          }
        }
        return max;
      }
      get isInt() {
        return !!this._def.checks.find((ch) => ch.kind === "int" || ch.kind === "multipleOf" && util.isInteger(ch.value));
      }
      get isFinite() {
        let max = null;
        let min = null;
        for (const ch of this._def.checks) {
          if (ch.kind === "finite" || ch.kind === "int" || ch.kind === "multipleOf") {
            return true;
          } else if (ch.kind === "min") {
            if (min === null || ch.value > min)
              min = ch.value;
          } else if (ch.kind === "max") {
            if (max === null || ch.value < max)
              max = ch.value;
          }
        }
        return Number.isFinite(min) && Number.isFinite(max);
      }
    };
    ZodNumber.create = (params) => {
      return new ZodNumber({
        checks: [],
        typeName: ZodFirstPartyTypeKind.ZodNumber,
        coerce: params?.coerce || false,
        ...processCreateParams(params)
      });
    };
    ZodBigInt = class _ZodBigInt extends ZodType {
      constructor() {
        super(...arguments);
        this.min = this.gte;
        this.max = this.lte;
      }
      _parse(input) {
        if (this._def.coerce) {
          try {
            input.data = BigInt(input.data);
          } catch {
            return this._getInvalidInput(input);
          }
        }
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.bigint) {
          return this._getInvalidInput(input);
        }
        let ctx = void 0;
        const status = new ParseStatus();
        for (const check of this._def.checks) {
          if (check.kind === "min") {
            const tooSmall = check.inclusive ? input.data < check.value : input.data <= check.value;
            if (tooSmall) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.too_small,
                type: "bigint",
                minimum: check.value,
                inclusive: check.inclusive,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "max") {
            const tooBig = check.inclusive ? input.data > check.value : input.data >= check.value;
            if (tooBig) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.too_big,
                type: "bigint",
                maximum: check.value,
                inclusive: check.inclusive,
                message: check.message
              });
              status.dirty();
            }
          } else if (check.kind === "multipleOf") {
            if (input.data % check.value !== BigInt(0)) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.not_multiple_of,
                multipleOf: check.value,
                message: check.message
              });
              status.dirty();
            }
          } else {
            util.assertNever(check);
          }
        }
        return { status: status.value, value: input.data };
      }
      _getInvalidInput(input) {
        const ctx = this._getOrReturnCtx(input);
        addIssueToContext(ctx, {
          code: ZodIssueCode.invalid_type,
          expected: ZodParsedType.bigint,
          received: ctx.parsedType
        });
        return INVALID;
      }
      gte(value, message) {
        return this.setLimit("min", value, true, errorUtil.toString(message));
      }
      gt(value, message) {
        return this.setLimit("min", value, false, errorUtil.toString(message));
      }
      lte(value, message) {
        return this.setLimit("max", value, true, errorUtil.toString(message));
      }
      lt(value, message) {
        return this.setLimit("max", value, false, errorUtil.toString(message));
      }
      setLimit(kind, value, inclusive, message) {
        return new _ZodBigInt({
          ...this._def,
          checks: [
            ...this._def.checks,
            {
              kind,
              value,
              inclusive,
              message: errorUtil.toString(message)
            }
          ]
        });
      }
      _addCheck(check) {
        return new _ZodBigInt({
          ...this._def,
          checks: [...this._def.checks, check]
        });
      }
      positive(message) {
        return this._addCheck({
          kind: "min",
          value: BigInt(0),
          inclusive: false,
          message: errorUtil.toString(message)
        });
      }
      negative(message) {
        return this._addCheck({
          kind: "max",
          value: BigInt(0),
          inclusive: false,
          message: errorUtil.toString(message)
        });
      }
      nonpositive(message) {
        return this._addCheck({
          kind: "max",
          value: BigInt(0),
          inclusive: true,
          message: errorUtil.toString(message)
        });
      }
      nonnegative(message) {
        return this._addCheck({
          kind: "min",
          value: BigInt(0),
          inclusive: true,
          message: errorUtil.toString(message)
        });
      }
      multipleOf(value, message) {
        return this._addCheck({
          kind: "multipleOf",
          value,
          message: errorUtil.toString(message)
        });
      }
      get minValue() {
        let min = null;
        for (const ch of this._def.checks) {
          if (ch.kind === "min") {
            if (min === null || ch.value > min)
              min = ch.value;
          }
        }
        return min;
      }
      get maxValue() {
        let max = null;
        for (const ch of this._def.checks) {
          if (ch.kind === "max") {
            if (max === null || ch.value < max)
              max = ch.value;
          }
        }
        return max;
      }
    };
    ZodBigInt.create = (params) => {
      return new ZodBigInt({
        checks: [],
        typeName: ZodFirstPartyTypeKind.ZodBigInt,
        coerce: params?.coerce ?? false,
        ...processCreateParams(params)
      });
    };
    ZodBoolean = class extends ZodType {
      _parse(input) {
        if (this._def.coerce) {
          input.data = Boolean(input.data);
        }
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.boolean) {
          const ctx = this._getOrReturnCtx(input);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.boolean,
            received: ctx.parsedType
          });
          return INVALID;
        }
        return OK(input.data);
      }
    };
    ZodBoolean.create = (params) => {
      return new ZodBoolean({
        typeName: ZodFirstPartyTypeKind.ZodBoolean,
        coerce: params?.coerce || false,
        ...processCreateParams(params)
      });
    };
    ZodDate = class _ZodDate extends ZodType {
      _parse(input) {
        if (this._def.coerce) {
          input.data = new Date(input.data);
        }
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.date) {
          const ctx2 = this._getOrReturnCtx(input);
          addIssueToContext(ctx2, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.date,
            received: ctx2.parsedType
          });
          return INVALID;
        }
        if (Number.isNaN(input.data.getTime())) {
          const ctx2 = this._getOrReturnCtx(input);
          addIssueToContext(ctx2, {
            code: ZodIssueCode.invalid_date
          });
          return INVALID;
        }
        const status = new ParseStatus();
        let ctx = void 0;
        for (const check of this._def.checks) {
          if (check.kind === "min") {
            if (input.data.getTime() < check.value) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.too_small,
                message: check.message,
                inclusive: true,
                exact: false,
                minimum: check.value,
                type: "date"
              });
              status.dirty();
            }
          } else if (check.kind === "max") {
            if (input.data.getTime() > check.value) {
              ctx = this._getOrReturnCtx(input, ctx);
              addIssueToContext(ctx, {
                code: ZodIssueCode.too_big,
                message: check.message,
                inclusive: true,
                exact: false,
                maximum: check.value,
                type: "date"
              });
              status.dirty();
            }
          } else {
            util.assertNever(check);
          }
        }
        return {
          status: status.value,
          value: new Date(input.data.getTime())
        };
      }
      _addCheck(check) {
        return new _ZodDate({
          ...this._def,
          checks: [...this._def.checks, check]
        });
      }
      min(minDate, message) {
        return this._addCheck({
          kind: "min",
          value: minDate.getTime(),
          message: errorUtil.toString(message)
        });
      }
      max(maxDate, message) {
        return this._addCheck({
          kind: "max",
          value: maxDate.getTime(),
          message: errorUtil.toString(message)
        });
      }
      get minDate() {
        let min = null;
        for (const ch of this._def.checks) {
          if (ch.kind === "min") {
            if (min === null || ch.value > min)
              min = ch.value;
          }
        }
        return min != null ? new Date(min) : null;
      }
      get maxDate() {
        let max = null;
        for (const ch of this._def.checks) {
          if (ch.kind === "max") {
            if (max === null || ch.value < max)
              max = ch.value;
          }
        }
        return max != null ? new Date(max) : null;
      }
    };
    ZodDate.create = (params) => {
      return new ZodDate({
        checks: [],
        coerce: params?.coerce || false,
        typeName: ZodFirstPartyTypeKind.ZodDate,
        ...processCreateParams(params)
      });
    };
    ZodSymbol = class extends ZodType {
      _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.symbol) {
          const ctx = this._getOrReturnCtx(input);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.symbol,
            received: ctx.parsedType
          });
          return INVALID;
        }
        return OK(input.data);
      }
    };
    ZodSymbol.create = (params) => {
      return new ZodSymbol({
        typeName: ZodFirstPartyTypeKind.ZodSymbol,
        ...processCreateParams(params)
      });
    };
    ZodUndefined = class extends ZodType {
      _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.undefined) {
          const ctx = this._getOrReturnCtx(input);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.undefined,
            received: ctx.parsedType
          });
          return INVALID;
        }
        return OK(input.data);
      }
    };
    ZodUndefined.create = (params) => {
      return new ZodUndefined({
        typeName: ZodFirstPartyTypeKind.ZodUndefined,
        ...processCreateParams(params)
      });
    };
    ZodNull = class extends ZodType {
      _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.null) {
          const ctx = this._getOrReturnCtx(input);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.null,
            received: ctx.parsedType
          });
          return INVALID;
        }
        return OK(input.data);
      }
    };
    ZodNull.create = (params) => {
      return new ZodNull({
        typeName: ZodFirstPartyTypeKind.ZodNull,
        ...processCreateParams(params)
      });
    };
    ZodAny = class extends ZodType {
      constructor() {
        super(...arguments);
        this._any = true;
      }
      _parse(input) {
        return OK(input.data);
      }
    };
    ZodAny.create = (params) => {
      return new ZodAny({
        typeName: ZodFirstPartyTypeKind.ZodAny,
        ...processCreateParams(params)
      });
    };
    ZodUnknown = class extends ZodType {
      constructor() {
        super(...arguments);
        this._unknown = true;
      }
      _parse(input) {
        return OK(input.data);
      }
    };
    ZodUnknown.create = (params) => {
      return new ZodUnknown({
        typeName: ZodFirstPartyTypeKind.ZodUnknown,
        ...processCreateParams(params)
      });
    };
    ZodNever = class extends ZodType {
      _parse(input) {
        const ctx = this._getOrReturnCtx(input);
        addIssueToContext(ctx, {
          code: ZodIssueCode.invalid_type,
          expected: ZodParsedType.never,
          received: ctx.parsedType
        });
        return INVALID;
      }
    };
    ZodNever.create = (params) => {
      return new ZodNever({
        typeName: ZodFirstPartyTypeKind.ZodNever,
        ...processCreateParams(params)
      });
    };
    ZodVoid = class extends ZodType {
      _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.undefined) {
          const ctx = this._getOrReturnCtx(input);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.void,
            received: ctx.parsedType
          });
          return INVALID;
        }
        return OK(input.data);
      }
    };
    ZodVoid.create = (params) => {
      return new ZodVoid({
        typeName: ZodFirstPartyTypeKind.ZodVoid,
        ...processCreateParams(params)
      });
    };
    ZodArray = class _ZodArray extends ZodType {
      _parse(input) {
        const { ctx, status } = this._processInputParams(input);
        const def = this._def;
        if (ctx.parsedType !== ZodParsedType.array) {
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.array,
            received: ctx.parsedType
          });
          return INVALID;
        }
        if (def.exactLength !== null) {
          const tooBig = ctx.data.length > def.exactLength.value;
          const tooSmall = ctx.data.length < def.exactLength.value;
          if (tooBig || tooSmall) {
            addIssueToContext(ctx, {
              code: tooBig ? ZodIssueCode.too_big : ZodIssueCode.too_small,
              minimum: tooSmall ? def.exactLength.value : void 0,
              maximum: tooBig ? def.exactLength.value : void 0,
              type: "array",
              inclusive: true,
              exact: true,
              message: def.exactLength.message
            });
            status.dirty();
          }
        }
        if (def.minLength !== null) {
          if (ctx.data.length < def.minLength.value) {
            addIssueToContext(ctx, {
              code: ZodIssueCode.too_small,
              minimum: def.minLength.value,
              type: "array",
              inclusive: true,
              exact: false,
              message: def.minLength.message
            });
            status.dirty();
          }
        }
        if (def.maxLength !== null) {
          if (ctx.data.length > def.maxLength.value) {
            addIssueToContext(ctx, {
              code: ZodIssueCode.too_big,
              maximum: def.maxLength.value,
              type: "array",
              inclusive: true,
              exact: false,
              message: def.maxLength.message
            });
            status.dirty();
          }
        }
        if (ctx.common.async) {
          return Promise.all([...ctx.data].map((item, i) => {
            return def.type._parseAsync(new ParseInputLazyPath(ctx, item, ctx.path, i));
          })).then((result2) => {
            return ParseStatus.mergeArray(status, result2);
          });
        }
        const result = [...ctx.data].map((item, i) => {
          return def.type._parseSync(new ParseInputLazyPath(ctx, item, ctx.path, i));
        });
        return ParseStatus.mergeArray(status, result);
      }
      get element() {
        return this._def.type;
      }
      min(minLength, message) {
        return new _ZodArray({
          ...this._def,
          minLength: { value: minLength, message: errorUtil.toString(message) }
        });
      }
      max(maxLength, message) {
        return new _ZodArray({
          ...this._def,
          maxLength: { value: maxLength, message: errorUtil.toString(message) }
        });
      }
      length(len, message) {
        return new _ZodArray({
          ...this._def,
          exactLength: { value: len, message: errorUtil.toString(message) }
        });
      }
      nonempty(message) {
        return this.min(1, message);
      }
    };
    ZodArray.create = (schema, params) => {
      return new ZodArray({
        type: schema,
        minLength: null,
        maxLength: null,
        exactLength: null,
        typeName: ZodFirstPartyTypeKind.ZodArray,
        ...processCreateParams(params)
      });
    };
    ZodObject = class _ZodObject extends ZodType {
      constructor() {
        super(...arguments);
        this._cached = null;
        this.nonstrict = this.passthrough;
        this.augment = this.extend;
      }
      _getCached() {
        if (this._cached !== null)
          return this._cached;
        const shape = this._def.shape();
        const keys = util.objectKeys(shape);
        this._cached = { shape, keys };
        return this._cached;
      }
      _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.object) {
          const ctx2 = this._getOrReturnCtx(input);
          addIssueToContext(ctx2, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.object,
            received: ctx2.parsedType
          });
          return INVALID;
        }
        const { status, ctx } = this._processInputParams(input);
        const { shape, keys: shapeKeys } = this._getCached();
        const extraKeys = [];
        if (!(this._def.catchall instanceof ZodNever && this._def.unknownKeys === "strip")) {
          for (const key2 in ctx.data) {
            if (!shapeKeys.includes(key2)) {
              extraKeys.push(key2);
            }
          }
        }
        const pairs = [];
        for (const key2 of shapeKeys) {
          const keyValidator = shape[key2];
          const value = ctx.data[key2];
          pairs.push({
            key: { status: "valid", value: key2 },
            value: keyValidator._parse(new ParseInputLazyPath(ctx, value, ctx.path, key2)),
            alwaysSet: key2 in ctx.data
          });
        }
        if (this._def.catchall instanceof ZodNever) {
          const unknownKeys = this._def.unknownKeys;
          if (unknownKeys === "passthrough") {
            for (const key2 of extraKeys) {
              pairs.push({
                key: { status: "valid", value: key2 },
                value: { status: "valid", value: ctx.data[key2] }
              });
            }
          } else if (unknownKeys === "strict") {
            if (extraKeys.length > 0) {
              addIssueToContext(ctx, {
                code: ZodIssueCode.unrecognized_keys,
                keys: extraKeys
              });
              status.dirty();
            }
          } else if (unknownKeys === "strip") {
          } else {
            throw new Error(`Internal ZodObject error: invalid unknownKeys value.`);
          }
        } else {
          const catchall = this._def.catchall;
          for (const key2 of extraKeys) {
            const value = ctx.data[key2];
            pairs.push({
              key: { status: "valid", value: key2 },
              value: catchall._parse(
                new ParseInputLazyPath(ctx, value, ctx.path, key2)
                //, ctx.child(key), value, getParsedType(value)
              ),
              alwaysSet: key2 in ctx.data
            });
          }
        }
        if (ctx.common.async) {
          return Promise.resolve().then(async () => {
            const syncPairs = [];
            for (const pair of pairs) {
              const key2 = await pair.key;
              const value = await pair.value;
              syncPairs.push({
                key: key2,
                value,
                alwaysSet: pair.alwaysSet
              });
            }
            return syncPairs;
          }).then((syncPairs) => {
            return ParseStatus.mergeObjectSync(status, syncPairs);
          });
        } else {
          return ParseStatus.mergeObjectSync(status, pairs);
        }
      }
      get shape() {
        return this._def.shape();
      }
      strict(message) {
        errorUtil.errToObj;
        return new _ZodObject({
          ...this._def,
          unknownKeys: "strict",
          ...message !== void 0 ? {
            errorMap: (issue, ctx) => {
              const defaultError = this._def.errorMap?.(issue, ctx).message ?? ctx.defaultError;
              if (issue.code === "unrecognized_keys")
                return {
                  message: errorUtil.errToObj(message).message ?? defaultError
                };
              return {
                message: defaultError
              };
            }
          } : {}
        });
      }
      strip() {
        return new _ZodObject({
          ...this._def,
          unknownKeys: "strip"
        });
      }
      passthrough() {
        return new _ZodObject({
          ...this._def,
          unknownKeys: "passthrough"
        });
      }
      // const AugmentFactory =
      //   <Def extends ZodObjectDef>(def: Def) =>
      //   <Augmentation extends ZodRawShape>(
      //     augmentation: Augmentation
      //   ): ZodObject<
      //     extendShape<ReturnType<Def["shape"]>, Augmentation>,
      //     Def["unknownKeys"],
      //     Def["catchall"]
      //   > => {
      //     return new ZodObject({
      //       ...def,
      //       shape: () => ({
      //         ...def.shape(),
      //         ...augmentation,
      //       }),
      //     }) as any;
      //   };
      extend(augmentation) {
        return new _ZodObject({
          ...this._def,
          shape: () => ({
            ...this._def.shape(),
            ...augmentation
          })
        });
      }
      /**
       * Prior to zod@1.0.12 there was a bug in the
       * inferred type of merged objects. Please
       * upgrade if you are experiencing issues.
       */
      merge(merging) {
        const merged = new _ZodObject({
          unknownKeys: merging._def.unknownKeys,
          catchall: merging._def.catchall,
          shape: () => ({
            ...this._def.shape(),
            ...merging._def.shape()
          }),
          typeName: ZodFirstPartyTypeKind.ZodObject
        });
        return merged;
      }
      // merge<
      //   Incoming extends AnyZodObject,
      //   Augmentation extends Incoming["shape"],
      //   NewOutput extends {
      //     [k in keyof Augmentation | keyof Output]: k extends keyof Augmentation
      //       ? Augmentation[k]["_output"]
      //       : k extends keyof Output
      //       ? Output[k]
      //       : never;
      //   },
      //   NewInput extends {
      //     [k in keyof Augmentation | keyof Input]: k extends keyof Augmentation
      //       ? Augmentation[k]["_input"]
      //       : k extends keyof Input
      //       ? Input[k]
      //       : never;
      //   }
      // >(
      //   merging: Incoming
      // ): ZodObject<
      //   extendShape<T, ReturnType<Incoming["_def"]["shape"]>>,
      //   Incoming["_def"]["unknownKeys"],
      //   Incoming["_def"]["catchall"],
      //   NewOutput,
      //   NewInput
      // > {
      //   const merged: any = new ZodObject({
      //     unknownKeys: merging._def.unknownKeys,
      //     catchall: merging._def.catchall,
      //     shape: () =>
      //       objectUtil.mergeShapes(this._def.shape(), merging._def.shape()),
      //     typeName: ZodFirstPartyTypeKind.ZodObject,
      //   }) as any;
      //   return merged;
      // }
      setKey(key2, schema) {
        return this.augment({ [key2]: schema });
      }
      // merge<Incoming extends AnyZodObject>(
      //   merging: Incoming
      // ): //ZodObject<T & Incoming["_shape"], UnknownKeys, Catchall> = (merging) => {
      // ZodObject<
      //   extendShape<T, ReturnType<Incoming["_def"]["shape"]>>,
      //   Incoming["_def"]["unknownKeys"],
      //   Incoming["_def"]["catchall"]
      // > {
      //   // const mergedShape = objectUtil.mergeShapes(
      //   //   this._def.shape(),
      //   //   merging._def.shape()
      //   // );
      //   const merged: any = new ZodObject({
      //     unknownKeys: merging._def.unknownKeys,
      //     catchall: merging._def.catchall,
      //     shape: () =>
      //       objectUtil.mergeShapes(this._def.shape(), merging._def.shape()),
      //     typeName: ZodFirstPartyTypeKind.ZodObject,
      //   }) as any;
      //   return merged;
      // }
      catchall(index) {
        return new _ZodObject({
          ...this._def,
          catchall: index
        });
      }
      pick(mask) {
        const shape = {};
        for (const key2 of util.objectKeys(mask)) {
          if (mask[key2] && this.shape[key2]) {
            shape[key2] = this.shape[key2];
          }
        }
        return new _ZodObject({
          ...this._def,
          shape: () => shape
        });
      }
      omit(mask) {
        const shape = {};
        for (const key2 of util.objectKeys(this.shape)) {
          if (!mask[key2]) {
            shape[key2] = this.shape[key2];
          }
        }
        return new _ZodObject({
          ...this._def,
          shape: () => shape
        });
      }
      /**
       * @deprecated
       */
      deepPartial() {
        return deepPartialify(this);
      }
      partial(mask) {
        const newShape = {};
        for (const key2 of util.objectKeys(this.shape)) {
          const fieldSchema = this.shape[key2];
          if (mask && !mask[key2]) {
            newShape[key2] = fieldSchema;
          } else {
            newShape[key2] = fieldSchema.optional();
          }
        }
        return new _ZodObject({
          ...this._def,
          shape: () => newShape
        });
      }
      required(mask) {
        const newShape = {};
        for (const key2 of util.objectKeys(this.shape)) {
          if (mask && !mask[key2]) {
            newShape[key2] = this.shape[key2];
          } else {
            const fieldSchema = this.shape[key2];
            let newField = fieldSchema;
            while (newField instanceof ZodOptional) {
              newField = newField._def.innerType;
            }
            newShape[key2] = newField;
          }
        }
        return new _ZodObject({
          ...this._def,
          shape: () => newShape
        });
      }
      keyof() {
        return createZodEnum(util.objectKeys(this.shape));
      }
    };
    ZodObject.create = (shape, params) => {
      return new ZodObject({
        shape: () => shape,
        unknownKeys: "strip",
        catchall: ZodNever.create(),
        typeName: ZodFirstPartyTypeKind.ZodObject,
        ...processCreateParams(params)
      });
    };
    ZodObject.strictCreate = (shape, params) => {
      return new ZodObject({
        shape: () => shape,
        unknownKeys: "strict",
        catchall: ZodNever.create(),
        typeName: ZodFirstPartyTypeKind.ZodObject,
        ...processCreateParams(params)
      });
    };
    ZodObject.lazycreate = (shape, params) => {
      return new ZodObject({
        shape,
        unknownKeys: "strip",
        catchall: ZodNever.create(),
        typeName: ZodFirstPartyTypeKind.ZodObject,
        ...processCreateParams(params)
      });
    };
    ZodUnion = class extends ZodType {
      _parse(input) {
        const { ctx } = this._processInputParams(input);
        const options2 = this._def.options;
        function handleResults(results) {
          for (const result of results) {
            if (result.result.status === "valid") {
              return result.result;
            }
          }
          for (const result of results) {
            if (result.result.status === "dirty") {
              ctx.common.issues.push(...result.ctx.common.issues);
              return result.result;
            }
          }
          const unionErrors = results.map((result) => new ZodError(result.ctx.common.issues));
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_union,
            unionErrors
          });
          return INVALID;
        }
        if (ctx.common.async) {
          return Promise.all(options2.map(async (option) => {
            const childCtx = {
              ...ctx,
              common: {
                ...ctx.common,
                issues: []
              },
              parent: null
            };
            return {
              result: await option._parseAsync({
                data: ctx.data,
                path: ctx.path,
                parent: childCtx
              }),
              ctx: childCtx
            };
          })).then(handleResults);
        } else {
          let dirty = void 0;
          const issues = [];
          for (const option of options2) {
            const childCtx = {
              ...ctx,
              common: {
                ...ctx.common,
                issues: []
              },
              parent: null
            };
            const result = option._parseSync({
              data: ctx.data,
              path: ctx.path,
              parent: childCtx
            });
            if (result.status === "valid") {
              return result;
            } else if (result.status === "dirty" && !dirty) {
              dirty = { result, ctx: childCtx };
            }
            if (childCtx.common.issues.length) {
              issues.push(childCtx.common.issues);
            }
          }
          if (dirty) {
            ctx.common.issues.push(...dirty.ctx.common.issues);
            return dirty.result;
          }
          const unionErrors = issues.map((issues2) => new ZodError(issues2));
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_union,
            unionErrors
          });
          return INVALID;
        }
      }
      get options() {
        return this._def.options;
      }
    };
    ZodUnion.create = (types, params) => {
      return new ZodUnion({
        options: types,
        typeName: ZodFirstPartyTypeKind.ZodUnion,
        ...processCreateParams(params)
      });
    };
    getDiscriminator = (type) => {
      if (type instanceof ZodLazy) {
        return getDiscriminator(type.schema);
      } else if (type instanceof ZodEffects) {
        return getDiscriminator(type.innerType());
      } else if (type instanceof ZodLiteral) {
        return [type.value];
      } else if (type instanceof ZodEnum) {
        return type.options;
      } else if (type instanceof ZodNativeEnum) {
        return util.objectValues(type.enum);
      } else if (type instanceof ZodDefault) {
        return getDiscriminator(type._def.innerType);
      } else if (type instanceof ZodUndefined) {
        return [void 0];
      } else if (type instanceof ZodNull) {
        return [null];
      } else if (type instanceof ZodOptional) {
        return [void 0, ...getDiscriminator(type.unwrap())];
      } else if (type instanceof ZodNullable) {
        return [null, ...getDiscriminator(type.unwrap())];
      } else if (type instanceof ZodBranded) {
        return getDiscriminator(type.unwrap());
      } else if (type instanceof ZodReadonly) {
        return getDiscriminator(type.unwrap());
      } else if (type instanceof ZodCatch) {
        return getDiscriminator(type._def.innerType);
      } else {
        return [];
      }
    };
    ZodDiscriminatedUnion = class _ZodDiscriminatedUnion extends ZodType {
      _parse(input) {
        const { ctx } = this._processInputParams(input);
        if (ctx.parsedType !== ZodParsedType.object) {
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.object,
            received: ctx.parsedType
          });
          return INVALID;
        }
        const discriminator = this.discriminator;
        const discriminatorValue = ctx.data[discriminator];
        const option = this.optionsMap.get(discriminatorValue);
        if (!option) {
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_union_discriminator,
            options: Array.from(this.optionsMap.keys()),
            path: [discriminator]
          });
          return INVALID;
        }
        if (ctx.common.async) {
          return option._parseAsync({
            data: ctx.data,
            path: ctx.path,
            parent: ctx
          });
        } else {
          return option._parseSync({
            data: ctx.data,
            path: ctx.path,
            parent: ctx
          });
        }
      }
      get discriminator() {
        return this._def.discriminator;
      }
      get options() {
        return this._def.options;
      }
      get optionsMap() {
        return this._def.optionsMap;
      }
      /**
       * The constructor of the discriminated union schema. Its behaviour is very similar to that of the normal z.union() constructor.
       * However, it only allows a union of objects, all of which need to share a discriminator property. This property must
       * have a different value for each object in the union.
       * @param discriminator the name of the discriminator property
       * @param types an array of object schemas
       * @param params
       */
      static create(discriminator, options2, params) {
        const optionsMap = /* @__PURE__ */ new Map();
        for (const type of options2) {
          const discriminatorValues = getDiscriminator(type.shape[discriminator]);
          if (!discriminatorValues.length) {
            throw new Error(`A discriminator value for key \`${discriminator}\` could not be extracted from all schema options`);
          }
          for (const value of discriminatorValues) {
            if (optionsMap.has(value)) {
              throw new Error(`Discriminator property ${String(discriminator)} has duplicate value ${String(value)}`);
            }
            optionsMap.set(value, type);
          }
        }
        return new _ZodDiscriminatedUnion({
          typeName: ZodFirstPartyTypeKind.ZodDiscriminatedUnion,
          discriminator,
          options: options2,
          optionsMap,
          ...processCreateParams(params)
        });
      }
    };
    ZodIntersection = class extends ZodType {
      _parse(input) {
        const { status, ctx } = this._processInputParams(input);
        const handleParsed = (parsedLeft, parsedRight) => {
          if (isAborted(parsedLeft) || isAborted(parsedRight)) {
            return INVALID;
          }
          const merged = mergeValues(parsedLeft.value, parsedRight.value);
          if (!merged.valid) {
            addIssueToContext(ctx, {
              code: ZodIssueCode.invalid_intersection_types
            });
            return INVALID;
          }
          if (isDirty(parsedLeft) || isDirty(parsedRight)) {
            status.dirty();
          }
          return { status: status.value, value: merged.data };
        };
        if (ctx.common.async) {
          return Promise.all([
            this._def.left._parseAsync({
              data: ctx.data,
              path: ctx.path,
              parent: ctx
            }),
            this._def.right._parseAsync({
              data: ctx.data,
              path: ctx.path,
              parent: ctx
            })
          ]).then(([left, right]) => handleParsed(left, right));
        } else {
          return handleParsed(this._def.left._parseSync({
            data: ctx.data,
            path: ctx.path,
            parent: ctx
          }), this._def.right._parseSync({
            data: ctx.data,
            path: ctx.path,
            parent: ctx
          }));
        }
      }
    };
    ZodIntersection.create = (left, right, params) => {
      return new ZodIntersection({
        left,
        right,
        typeName: ZodFirstPartyTypeKind.ZodIntersection,
        ...processCreateParams(params)
      });
    };
    ZodTuple = class _ZodTuple extends ZodType {
      _parse(input) {
        const { status, ctx } = this._processInputParams(input);
        if (ctx.parsedType !== ZodParsedType.array) {
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.array,
            received: ctx.parsedType
          });
          return INVALID;
        }
        if (ctx.data.length < this._def.items.length) {
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_small,
            minimum: this._def.items.length,
            inclusive: true,
            exact: false,
            type: "array"
          });
          return INVALID;
        }
        const rest = this._def.rest;
        if (!rest && ctx.data.length > this._def.items.length) {
          addIssueToContext(ctx, {
            code: ZodIssueCode.too_big,
            maximum: this._def.items.length,
            inclusive: true,
            exact: false,
            type: "array"
          });
          status.dirty();
        }
        const items = [...ctx.data].map((item, itemIndex) => {
          const schema = this._def.items[itemIndex] || this._def.rest;
          if (!schema)
            return null;
          return schema._parse(new ParseInputLazyPath(ctx, item, ctx.path, itemIndex));
        }).filter((x) => !!x);
        if (ctx.common.async) {
          return Promise.all(items).then((results) => {
            return ParseStatus.mergeArray(status, results);
          });
        } else {
          return ParseStatus.mergeArray(status, items);
        }
      }
      get items() {
        return this._def.items;
      }
      rest(rest) {
        return new _ZodTuple({
          ...this._def,
          rest
        });
      }
    };
    ZodTuple.create = (schemas, params) => {
      if (!Array.isArray(schemas)) {
        throw new Error("You must pass an array of schemas to z.tuple([ ... ])");
      }
      return new ZodTuple({
        items: schemas,
        typeName: ZodFirstPartyTypeKind.ZodTuple,
        rest: null,
        ...processCreateParams(params)
      });
    };
    ZodRecord = class _ZodRecord extends ZodType {
      get keySchema() {
        return this._def.keyType;
      }
      get valueSchema() {
        return this._def.valueType;
      }
      _parse(input) {
        const { status, ctx } = this._processInputParams(input);
        if (ctx.parsedType !== ZodParsedType.object) {
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.object,
            received: ctx.parsedType
          });
          return INVALID;
        }
        const pairs = [];
        const keyType = this._def.keyType;
        const valueType = this._def.valueType;
        for (const key2 in ctx.data) {
          pairs.push({
            key: keyType._parse(new ParseInputLazyPath(ctx, key2, ctx.path, key2)),
            value: valueType._parse(new ParseInputLazyPath(ctx, ctx.data[key2], ctx.path, key2)),
            alwaysSet: key2 in ctx.data
          });
        }
        if (ctx.common.async) {
          return ParseStatus.mergeObjectAsync(status, pairs);
        } else {
          return ParseStatus.mergeObjectSync(status, pairs);
        }
      }
      get element() {
        return this._def.valueType;
      }
      static create(first, second, third) {
        if (second instanceof ZodType) {
          return new _ZodRecord({
            keyType: first,
            valueType: second,
            typeName: ZodFirstPartyTypeKind.ZodRecord,
            ...processCreateParams(third)
          });
        }
        return new _ZodRecord({
          keyType: ZodString.create(),
          valueType: first,
          typeName: ZodFirstPartyTypeKind.ZodRecord,
          ...processCreateParams(second)
        });
      }
    };
    ZodMap = class extends ZodType {
      get keySchema() {
        return this._def.keyType;
      }
      get valueSchema() {
        return this._def.valueType;
      }
      _parse(input) {
        const { status, ctx } = this._processInputParams(input);
        if (ctx.parsedType !== ZodParsedType.map) {
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.map,
            received: ctx.parsedType
          });
          return INVALID;
        }
        const keyType = this._def.keyType;
        const valueType = this._def.valueType;
        const pairs = [...ctx.data.entries()].map(([key2, value], index) => {
          return {
            key: keyType._parse(new ParseInputLazyPath(ctx, key2, ctx.path, [index, "key"])),
            value: valueType._parse(new ParseInputLazyPath(ctx, value, ctx.path, [index, "value"]))
          };
        });
        if (ctx.common.async) {
          const finalMap = /* @__PURE__ */ new Map();
          return Promise.resolve().then(async () => {
            for (const pair of pairs) {
              const key2 = await pair.key;
              const value = await pair.value;
              if (key2.status === "aborted" || value.status === "aborted") {
                return INVALID;
              }
              if (key2.status === "dirty" || value.status === "dirty") {
                status.dirty();
              }
              finalMap.set(key2.value, value.value);
            }
            return { status: status.value, value: finalMap };
          });
        } else {
          const finalMap = /* @__PURE__ */ new Map();
          for (const pair of pairs) {
            const key2 = pair.key;
            const value = pair.value;
            if (key2.status === "aborted" || value.status === "aborted") {
              return INVALID;
            }
            if (key2.status === "dirty" || value.status === "dirty") {
              status.dirty();
            }
            finalMap.set(key2.value, value.value);
          }
          return { status: status.value, value: finalMap };
        }
      }
    };
    ZodMap.create = (keyType, valueType, params) => {
      return new ZodMap({
        valueType,
        keyType,
        typeName: ZodFirstPartyTypeKind.ZodMap,
        ...processCreateParams(params)
      });
    };
    ZodSet = class _ZodSet extends ZodType {
      _parse(input) {
        const { status, ctx } = this._processInputParams(input);
        if (ctx.parsedType !== ZodParsedType.set) {
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.set,
            received: ctx.parsedType
          });
          return INVALID;
        }
        const def = this._def;
        if (def.minSize !== null) {
          if (ctx.data.size < def.minSize.value) {
            addIssueToContext(ctx, {
              code: ZodIssueCode.too_small,
              minimum: def.minSize.value,
              type: "set",
              inclusive: true,
              exact: false,
              message: def.minSize.message
            });
            status.dirty();
          }
        }
        if (def.maxSize !== null) {
          if (ctx.data.size > def.maxSize.value) {
            addIssueToContext(ctx, {
              code: ZodIssueCode.too_big,
              maximum: def.maxSize.value,
              type: "set",
              inclusive: true,
              exact: false,
              message: def.maxSize.message
            });
            status.dirty();
          }
        }
        const valueType = this._def.valueType;
        function finalizeSet(elements2) {
          const parsedSet = /* @__PURE__ */ new Set();
          for (const element of elements2) {
            if (element.status === "aborted")
              return INVALID;
            if (element.status === "dirty")
              status.dirty();
            parsedSet.add(element.value);
          }
          return { status: status.value, value: parsedSet };
        }
        const elements = [...ctx.data.values()].map((item, i) => valueType._parse(new ParseInputLazyPath(ctx, item, ctx.path, i)));
        if (ctx.common.async) {
          return Promise.all(elements).then((elements2) => finalizeSet(elements2));
        } else {
          return finalizeSet(elements);
        }
      }
      min(minSize, message) {
        return new _ZodSet({
          ...this._def,
          minSize: { value: minSize, message: errorUtil.toString(message) }
        });
      }
      max(maxSize, message) {
        return new _ZodSet({
          ...this._def,
          maxSize: { value: maxSize, message: errorUtil.toString(message) }
        });
      }
      size(size, message) {
        return this.min(size, message).max(size, message);
      }
      nonempty(message) {
        return this.min(1, message);
      }
    };
    ZodSet.create = (valueType, params) => {
      return new ZodSet({
        valueType,
        minSize: null,
        maxSize: null,
        typeName: ZodFirstPartyTypeKind.ZodSet,
        ...processCreateParams(params)
      });
    };
    ZodFunction = class _ZodFunction extends ZodType {
      constructor() {
        super(...arguments);
        this.validate = this.implement;
      }
      _parse(input) {
        const { ctx } = this._processInputParams(input);
        if (ctx.parsedType !== ZodParsedType.function) {
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.function,
            received: ctx.parsedType
          });
          return INVALID;
        }
        function makeArgsIssue(args, error) {
          return makeIssue({
            data: args,
            path: ctx.path,
            errorMaps: [ctx.common.contextualErrorMap, ctx.schemaErrorMap, getErrorMap(), en_default].filter((x) => !!x),
            issueData: {
              code: ZodIssueCode.invalid_arguments,
              argumentsError: error
            }
          });
        }
        function makeReturnsIssue(returns, error) {
          return makeIssue({
            data: returns,
            path: ctx.path,
            errorMaps: [ctx.common.contextualErrorMap, ctx.schemaErrorMap, getErrorMap(), en_default].filter((x) => !!x),
            issueData: {
              code: ZodIssueCode.invalid_return_type,
              returnTypeError: error
            }
          });
        }
        const params = { errorMap: ctx.common.contextualErrorMap };
        const fn = ctx.data;
        if (this._def.returns instanceof ZodPromise) {
          const me = this;
          return OK(async function(...args) {
            const error = new ZodError([]);
            const parsedArgs = await me._def.args.parseAsync(args, params).catch((e) => {
              error.addIssue(makeArgsIssue(args, e));
              throw error;
            });
            const result = await Reflect.apply(fn, this, parsedArgs);
            const parsedReturns = await me._def.returns._def.type.parseAsync(result, params).catch((e) => {
              error.addIssue(makeReturnsIssue(result, e));
              throw error;
            });
            return parsedReturns;
          });
        } else {
          const me = this;
          return OK(function(...args) {
            const parsedArgs = me._def.args.safeParse(args, params);
            if (!parsedArgs.success) {
              throw new ZodError([makeArgsIssue(args, parsedArgs.error)]);
            }
            const result = Reflect.apply(fn, this, parsedArgs.data);
            const parsedReturns = me._def.returns.safeParse(result, params);
            if (!parsedReturns.success) {
              throw new ZodError([makeReturnsIssue(result, parsedReturns.error)]);
            }
            return parsedReturns.data;
          });
        }
      }
      parameters() {
        return this._def.args;
      }
      returnType() {
        return this._def.returns;
      }
      args(...items) {
        return new _ZodFunction({
          ...this._def,
          args: ZodTuple.create(items).rest(ZodUnknown.create())
        });
      }
      returns(returnType) {
        return new _ZodFunction({
          ...this._def,
          returns: returnType
        });
      }
      implement(func) {
        const validatedFunc = this.parse(func);
        return validatedFunc;
      }
      strictImplement(func) {
        const validatedFunc = this.parse(func);
        return validatedFunc;
      }
      static create(args, returns, params) {
        return new _ZodFunction({
          args: args ? args : ZodTuple.create([]).rest(ZodUnknown.create()),
          returns: returns || ZodUnknown.create(),
          typeName: ZodFirstPartyTypeKind.ZodFunction,
          ...processCreateParams(params)
        });
      }
    };
    ZodLazy = class extends ZodType {
      get schema() {
        return this._def.getter();
      }
      _parse(input) {
        const { ctx } = this._processInputParams(input);
        const lazySchema = this._def.getter();
        return lazySchema._parse({ data: ctx.data, path: ctx.path, parent: ctx });
      }
    };
    ZodLazy.create = (getter, params) => {
      return new ZodLazy({
        getter,
        typeName: ZodFirstPartyTypeKind.ZodLazy,
        ...processCreateParams(params)
      });
    };
    ZodLiteral = class extends ZodType {
      _parse(input) {
        if (input.data !== this._def.value) {
          const ctx = this._getOrReturnCtx(input);
          addIssueToContext(ctx, {
            received: ctx.data,
            code: ZodIssueCode.invalid_literal,
            expected: this._def.value
          });
          return INVALID;
        }
        return { status: "valid", value: input.data };
      }
      get value() {
        return this._def.value;
      }
    };
    ZodLiteral.create = (value, params) => {
      return new ZodLiteral({
        value,
        typeName: ZodFirstPartyTypeKind.ZodLiteral,
        ...processCreateParams(params)
      });
    };
    ZodEnum = class _ZodEnum extends ZodType {
      _parse(input) {
        if (typeof input.data !== "string") {
          const ctx = this._getOrReturnCtx(input);
          const expectedValues = this._def.values;
          addIssueToContext(ctx, {
            expected: util.joinValues(expectedValues),
            received: ctx.parsedType,
            code: ZodIssueCode.invalid_type
          });
          return INVALID;
        }
        if (!this._cache) {
          this._cache = new Set(this._def.values);
        }
        if (!this._cache.has(input.data)) {
          const ctx = this._getOrReturnCtx(input);
          const expectedValues = this._def.values;
          addIssueToContext(ctx, {
            received: ctx.data,
            code: ZodIssueCode.invalid_enum_value,
            options: expectedValues
          });
          return INVALID;
        }
        return OK(input.data);
      }
      get options() {
        return this._def.values;
      }
      get enum() {
        const enumValues = {};
        for (const val of this._def.values) {
          enumValues[val] = val;
        }
        return enumValues;
      }
      get Values() {
        const enumValues = {};
        for (const val of this._def.values) {
          enumValues[val] = val;
        }
        return enumValues;
      }
      get Enum() {
        const enumValues = {};
        for (const val of this._def.values) {
          enumValues[val] = val;
        }
        return enumValues;
      }
      extract(values, newDef = this._def) {
        return _ZodEnum.create(values, {
          ...this._def,
          ...newDef
        });
      }
      exclude(values, newDef = this._def) {
        return _ZodEnum.create(this.options.filter((opt) => !values.includes(opt)), {
          ...this._def,
          ...newDef
        });
      }
    };
    ZodEnum.create = createZodEnum;
    ZodNativeEnum = class extends ZodType {
      _parse(input) {
        const nativeEnumValues = util.getValidEnumValues(this._def.values);
        const ctx = this._getOrReturnCtx(input);
        if (ctx.parsedType !== ZodParsedType.string && ctx.parsedType !== ZodParsedType.number) {
          const expectedValues = util.objectValues(nativeEnumValues);
          addIssueToContext(ctx, {
            expected: util.joinValues(expectedValues),
            received: ctx.parsedType,
            code: ZodIssueCode.invalid_type
          });
          return INVALID;
        }
        if (!this._cache) {
          this._cache = new Set(util.getValidEnumValues(this._def.values));
        }
        if (!this._cache.has(input.data)) {
          const expectedValues = util.objectValues(nativeEnumValues);
          addIssueToContext(ctx, {
            received: ctx.data,
            code: ZodIssueCode.invalid_enum_value,
            options: expectedValues
          });
          return INVALID;
        }
        return OK(input.data);
      }
      get enum() {
        return this._def.values;
      }
    };
    ZodNativeEnum.create = (values, params) => {
      return new ZodNativeEnum({
        values,
        typeName: ZodFirstPartyTypeKind.ZodNativeEnum,
        ...processCreateParams(params)
      });
    };
    ZodPromise = class extends ZodType {
      unwrap() {
        return this._def.type;
      }
      _parse(input) {
        const { ctx } = this._processInputParams(input);
        if (ctx.parsedType !== ZodParsedType.promise && ctx.common.async === false) {
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.promise,
            received: ctx.parsedType
          });
          return INVALID;
        }
        const promisified = ctx.parsedType === ZodParsedType.promise ? ctx.data : Promise.resolve(ctx.data);
        return OK(promisified.then((data) => {
          return this._def.type.parseAsync(data, {
            path: ctx.path,
            errorMap: ctx.common.contextualErrorMap
          });
        }));
      }
    };
    ZodPromise.create = (schema, params) => {
      return new ZodPromise({
        type: schema,
        typeName: ZodFirstPartyTypeKind.ZodPromise,
        ...processCreateParams(params)
      });
    };
    ZodEffects = class extends ZodType {
      innerType() {
        return this._def.schema;
      }
      sourceType() {
        return this._def.schema._def.typeName === ZodFirstPartyTypeKind.ZodEffects ? this._def.schema.sourceType() : this._def.schema;
      }
      _parse(input) {
        const { status, ctx } = this._processInputParams(input);
        const effect = this._def.effect || null;
        const checkCtx = {
          addIssue: (arg) => {
            addIssueToContext(ctx, arg);
            if (arg.fatal) {
              status.abort();
            } else {
              status.dirty();
            }
          },
          get path() {
            return ctx.path;
          }
        };
        checkCtx.addIssue = checkCtx.addIssue.bind(checkCtx);
        if (effect.type === "preprocess") {
          const processed = effect.transform(ctx.data, checkCtx);
          if (ctx.common.async) {
            return Promise.resolve(processed).then(async (processed2) => {
              if (status.value === "aborted")
                return INVALID;
              const result = await this._def.schema._parseAsync({
                data: processed2,
                path: ctx.path,
                parent: ctx
              });
              if (result.status === "aborted")
                return INVALID;
              if (result.status === "dirty")
                return DIRTY(result.value);
              if (status.value === "dirty")
                return DIRTY(result.value);
              return result;
            });
          } else {
            if (status.value === "aborted")
              return INVALID;
            const result = this._def.schema._parseSync({
              data: processed,
              path: ctx.path,
              parent: ctx
            });
            if (result.status === "aborted")
              return INVALID;
            if (result.status === "dirty")
              return DIRTY(result.value);
            if (status.value === "dirty")
              return DIRTY(result.value);
            return result;
          }
        }
        if (effect.type === "refinement") {
          const executeRefinement = (acc) => {
            const result = effect.refinement(acc, checkCtx);
            if (ctx.common.async) {
              return Promise.resolve(result);
            }
            if (result instanceof Promise) {
              throw new Error("Async refinement encountered during synchronous parse operation. Use .parseAsync instead.");
            }
            return acc;
          };
          if (ctx.common.async === false) {
            const inner = this._def.schema._parseSync({
              data: ctx.data,
              path: ctx.path,
              parent: ctx
            });
            if (inner.status === "aborted")
              return INVALID;
            if (inner.status === "dirty")
              status.dirty();
            executeRefinement(inner.value);
            return { status: status.value, value: inner.value };
          } else {
            return this._def.schema._parseAsync({ data: ctx.data, path: ctx.path, parent: ctx }).then((inner) => {
              if (inner.status === "aborted")
                return INVALID;
              if (inner.status === "dirty")
                status.dirty();
              return executeRefinement(inner.value).then(() => {
                return { status: status.value, value: inner.value };
              });
            });
          }
        }
        if (effect.type === "transform") {
          if (ctx.common.async === false) {
            const base = this._def.schema._parseSync({
              data: ctx.data,
              path: ctx.path,
              parent: ctx
            });
            if (!isValid(base))
              return INVALID;
            const result = effect.transform(base.value, checkCtx);
            if (result instanceof Promise) {
              throw new Error(`Asynchronous transform encountered during synchronous parse operation. Use .parseAsync instead.`);
            }
            return { status: status.value, value: result };
          } else {
            return this._def.schema._parseAsync({ data: ctx.data, path: ctx.path, parent: ctx }).then((base) => {
              if (!isValid(base))
                return INVALID;
              return Promise.resolve(effect.transform(base.value, checkCtx)).then((result) => ({
                status: status.value,
                value: result
              }));
            });
          }
        }
        util.assertNever(effect);
      }
    };
    ZodEffects.create = (schema, effect, params) => {
      return new ZodEffects({
        schema,
        typeName: ZodFirstPartyTypeKind.ZodEffects,
        effect,
        ...processCreateParams(params)
      });
    };
    ZodEffects.createWithPreprocess = (preprocess, schema, params) => {
      return new ZodEffects({
        schema,
        effect: { type: "preprocess", transform: preprocess },
        typeName: ZodFirstPartyTypeKind.ZodEffects,
        ...processCreateParams(params)
      });
    };
    ZodOptional = class extends ZodType {
      _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType === ZodParsedType.undefined) {
          return OK(void 0);
        }
        return this._def.innerType._parse(input);
      }
      unwrap() {
        return this._def.innerType;
      }
    };
    ZodOptional.create = (type, params) => {
      return new ZodOptional({
        innerType: type,
        typeName: ZodFirstPartyTypeKind.ZodOptional,
        ...processCreateParams(params)
      });
    };
    ZodNullable = class extends ZodType {
      _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType === ZodParsedType.null) {
          return OK(null);
        }
        return this._def.innerType._parse(input);
      }
      unwrap() {
        return this._def.innerType;
      }
    };
    ZodNullable.create = (type, params) => {
      return new ZodNullable({
        innerType: type,
        typeName: ZodFirstPartyTypeKind.ZodNullable,
        ...processCreateParams(params)
      });
    };
    ZodDefault = class extends ZodType {
      _parse(input) {
        const { ctx } = this._processInputParams(input);
        let data = ctx.data;
        if (ctx.parsedType === ZodParsedType.undefined) {
          data = this._def.defaultValue();
        }
        return this._def.innerType._parse({
          data,
          path: ctx.path,
          parent: ctx
        });
      }
      removeDefault() {
        return this._def.innerType;
      }
    };
    ZodDefault.create = (type, params) => {
      return new ZodDefault({
        innerType: type,
        typeName: ZodFirstPartyTypeKind.ZodDefault,
        defaultValue: typeof params.default === "function" ? params.default : () => params.default,
        ...processCreateParams(params)
      });
    };
    ZodCatch = class extends ZodType {
      _parse(input) {
        const { ctx } = this._processInputParams(input);
        const newCtx = {
          ...ctx,
          common: {
            ...ctx.common,
            issues: []
          }
        };
        const result = this._def.innerType._parse({
          data: newCtx.data,
          path: newCtx.path,
          parent: {
            ...newCtx
          }
        });
        if (isAsync(result)) {
          return result.then((result2) => {
            return {
              status: "valid",
              value: result2.status === "valid" ? result2.value : this._def.catchValue({
                get error() {
                  return new ZodError(newCtx.common.issues);
                },
                input: newCtx.data
              })
            };
          });
        } else {
          return {
            status: "valid",
            value: result.status === "valid" ? result.value : this._def.catchValue({
              get error() {
                return new ZodError(newCtx.common.issues);
              },
              input: newCtx.data
            })
          };
        }
      }
      removeCatch() {
        return this._def.innerType;
      }
    };
    ZodCatch.create = (type, params) => {
      return new ZodCatch({
        innerType: type,
        typeName: ZodFirstPartyTypeKind.ZodCatch,
        catchValue: typeof params.catch === "function" ? params.catch : () => params.catch,
        ...processCreateParams(params)
      });
    };
    ZodNaN = class extends ZodType {
      _parse(input) {
        const parsedType = this._getType(input);
        if (parsedType !== ZodParsedType.nan) {
          const ctx = this._getOrReturnCtx(input);
          addIssueToContext(ctx, {
            code: ZodIssueCode.invalid_type,
            expected: ZodParsedType.nan,
            received: ctx.parsedType
          });
          return INVALID;
        }
        return { status: "valid", value: input.data };
      }
    };
    ZodNaN.create = (params) => {
      return new ZodNaN({
        typeName: ZodFirstPartyTypeKind.ZodNaN,
        ...processCreateParams(params)
      });
    };
    BRAND = Symbol("zod_brand");
    ZodBranded = class extends ZodType {
      _parse(input) {
        const { ctx } = this._processInputParams(input);
        const data = ctx.data;
        return this._def.type._parse({
          data,
          path: ctx.path,
          parent: ctx
        });
      }
      unwrap() {
        return this._def.type;
      }
    };
    ZodPipeline = class _ZodPipeline extends ZodType {
      _parse(input) {
        const { status, ctx } = this._processInputParams(input);
        if (ctx.common.async) {
          const handleAsync = async () => {
            const inResult = await this._def.in._parseAsync({
              data: ctx.data,
              path: ctx.path,
              parent: ctx
            });
            if (inResult.status === "aborted")
              return INVALID;
            if (inResult.status === "dirty") {
              status.dirty();
              return DIRTY(inResult.value);
            } else {
              return this._def.out._parseAsync({
                data: inResult.value,
                path: ctx.path,
                parent: ctx
              });
            }
          };
          return handleAsync();
        } else {
          const inResult = this._def.in._parseSync({
            data: ctx.data,
            path: ctx.path,
            parent: ctx
          });
          if (inResult.status === "aborted")
            return INVALID;
          if (inResult.status === "dirty") {
            status.dirty();
            return {
              status: "dirty",
              value: inResult.value
            };
          } else {
            return this._def.out._parseSync({
              data: inResult.value,
              path: ctx.path,
              parent: ctx
            });
          }
        }
      }
      static create(a, b) {
        return new _ZodPipeline({
          in: a,
          out: b,
          typeName: ZodFirstPartyTypeKind.ZodPipeline
        });
      }
    };
    ZodReadonly = class extends ZodType {
      _parse(input) {
        const result = this._def.innerType._parse(input);
        const freeze = (data) => {
          if (isValid(data)) {
            data.value = Object.freeze(data.value);
          }
          return data;
        };
        return isAsync(result) ? result.then((data) => freeze(data)) : freeze(result);
      }
      unwrap() {
        return this._def.innerType;
      }
    };
    ZodReadonly.create = (type, params) => {
      return new ZodReadonly({
        innerType: type,
        typeName: ZodFirstPartyTypeKind.ZodReadonly,
        ...processCreateParams(params)
      });
    };
    late = {
      object: ZodObject.lazycreate
    };
    (function(ZodFirstPartyTypeKind2) {
      ZodFirstPartyTypeKind2["ZodString"] = "ZodString";
      ZodFirstPartyTypeKind2["ZodNumber"] = "ZodNumber";
      ZodFirstPartyTypeKind2["ZodNaN"] = "ZodNaN";
      ZodFirstPartyTypeKind2["ZodBigInt"] = "ZodBigInt";
      ZodFirstPartyTypeKind2["ZodBoolean"] = "ZodBoolean";
      ZodFirstPartyTypeKind2["ZodDate"] = "ZodDate";
      ZodFirstPartyTypeKind2["ZodSymbol"] = "ZodSymbol";
      ZodFirstPartyTypeKind2["ZodUndefined"] = "ZodUndefined";
      ZodFirstPartyTypeKind2["ZodNull"] = "ZodNull";
      ZodFirstPartyTypeKind2["ZodAny"] = "ZodAny";
      ZodFirstPartyTypeKind2["ZodUnknown"] = "ZodUnknown";
      ZodFirstPartyTypeKind2["ZodNever"] = "ZodNever";
      ZodFirstPartyTypeKind2["ZodVoid"] = "ZodVoid";
      ZodFirstPartyTypeKind2["ZodArray"] = "ZodArray";
      ZodFirstPartyTypeKind2["ZodObject"] = "ZodObject";
      ZodFirstPartyTypeKind2["ZodUnion"] = "ZodUnion";
      ZodFirstPartyTypeKind2["ZodDiscriminatedUnion"] = "ZodDiscriminatedUnion";
      ZodFirstPartyTypeKind2["ZodIntersection"] = "ZodIntersection";
      ZodFirstPartyTypeKind2["ZodTuple"] = "ZodTuple";
      ZodFirstPartyTypeKind2["ZodRecord"] = "ZodRecord";
      ZodFirstPartyTypeKind2["ZodMap"] = "ZodMap";
      ZodFirstPartyTypeKind2["ZodSet"] = "ZodSet";
      ZodFirstPartyTypeKind2["ZodFunction"] = "ZodFunction";
      ZodFirstPartyTypeKind2["ZodLazy"] = "ZodLazy";
      ZodFirstPartyTypeKind2["ZodLiteral"] = "ZodLiteral";
      ZodFirstPartyTypeKind2["ZodEnum"] = "ZodEnum";
      ZodFirstPartyTypeKind2["ZodEffects"] = "ZodEffects";
      ZodFirstPartyTypeKind2["ZodNativeEnum"] = "ZodNativeEnum";
      ZodFirstPartyTypeKind2["ZodOptional"] = "ZodOptional";
      ZodFirstPartyTypeKind2["ZodNullable"] = "ZodNullable";
      ZodFirstPartyTypeKind2["ZodDefault"] = "ZodDefault";
      ZodFirstPartyTypeKind2["ZodCatch"] = "ZodCatch";
      ZodFirstPartyTypeKind2["ZodPromise"] = "ZodPromise";
      ZodFirstPartyTypeKind2["ZodBranded"] = "ZodBranded";
      ZodFirstPartyTypeKind2["ZodPipeline"] = "ZodPipeline";
      ZodFirstPartyTypeKind2["ZodReadonly"] = "ZodReadonly";
    })(ZodFirstPartyTypeKind || (ZodFirstPartyTypeKind = {}));
    instanceOfType = (cls, params = {
      message: `Input not instance of ${cls.name}`
    }) => custom((data) => data instanceof cls, params);
    stringType = ZodString.create;
    numberType = ZodNumber.create;
    nanType = ZodNaN.create;
    bigIntType = ZodBigInt.create;
    booleanType = ZodBoolean.create;
    dateType = ZodDate.create;
    symbolType = ZodSymbol.create;
    undefinedType = ZodUndefined.create;
    nullType = ZodNull.create;
    anyType = ZodAny.create;
    unknownType = ZodUnknown.create;
    neverType = ZodNever.create;
    voidType = ZodVoid.create;
    arrayType = ZodArray.create;
    objectType = ZodObject.create;
    strictObjectType = ZodObject.strictCreate;
    unionType = ZodUnion.create;
    discriminatedUnionType = ZodDiscriminatedUnion.create;
    intersectionType = ZodIntersection.create;
    tupleType = ZodTuple.create;
    recordType = ZodRecord.create;
    mapType = ZodMap.create;
    setType = ZodSet.create;
    functionType = ZodFunction.create;
    lazyType = ZodLazy.create;
    literalType = ZodLiteral.create;
    enumType = ZodEnum.create;
    nativeEnumType = ZodNativeEnum.create;
    promiseType = ZodPromise.create;
    effectsType = ZodEffects.create;
    optionalType = ZodOptional.create;
    nullableType = ZodNullable.create;
    preprocessType = ZodEffects.createWithPreprocess;
    pipelineType = ZodPipeline.create;
    ostring = () => stringType().optional();
    onumber = () => numberType().optional();
    oboolean = () => booleanType().optional();
    coerce = {
      string: ((arg) => ZodString.create({ ...arg, coerce: true })),
      number: ((arg) => ZodNumber.create({ ...arg, coerce: true })),
      boolean: ((arg) => ZodBoolean.create({
        ...arg,
        coerce: true
      })),
      bigint: ((arg) => ZodBigInt.create({ ...arg, coerce: true })),
      date: ((arg) => ZodDate.create({ ...arg, coerce: true }))
    };
    NEVER = INVALID;
  }
});

// node_modules/zod/v3/external.js
var external_exports = {};
__export(external_exports, {
  BRAND: () => BRAND,
  DIRTY: () => DIRTY,
  EMPTY_PATH: () => EMPTY_PATH,
  INVALID: () => INVALID,
  NEVER: () => NEVER,
  OK: () => OK,
  ParseStatus: () => ParseStatus,
  Schema: () => ZodType,
  ZodAny: () => ZodAny,
  ZodArray: () => ZodArray,
  ZodBigInt: () => ZodBigInt,
  ZodBoolean: () => ZodBoolean,
  ZodBranded: () => ZodBranded,
  ZodCatch: () => ZodCatch,
  ZodDate: () => ZodDate,
  ZodDefault: () => ZodDefault,
  ZodDiscriminatedUnion: () => ZodDiscriminatedUnion,
  ZodEffects: () => ZodEffects,
  ZodEnum: () => ZodEnum,
  ZodError: () => ZodError,
  ZodFirstPartyTypeKind: () => ZodFirstPartyTypeKind,
  ZodFunction: () => ZodFunction,
  ZodIntersection: () => ZodIntersection,
  ZodIssueCode: () => ZodIssueCode,
  ZodLazy: () => ZodLazy,
  ZodLiteral: () => ZodLiteral,
  ZodMap: () => ZodMap,
  ZodNaN: () => ZodNaN,
  ZodNativeEnum: () => ZodNativeEnum,
  ZodNever: () => ZodNever,
  ZodNull: () => ZodNull,
  ZodNullable: () => ZodNullable,
  ZodNumber: () => ZodNumber,
  ZodObject: () => ZodObject,
  ZodOptional: () => ZodOptional,
  ZodParsedType: () => ZodParsedType,
  ZodPipeline: () => ZodPipeline,
  ZodPromise: () => ZodPromise,
  ZodReadonly: () => ZodReadonly,
  ZodRecord: () => ZodRecord,
  ZodSchema: () => ZodType,
  ZodSet: () => ZodSet,
  ZodString: () => ZodString,
  ZodSymbol: () => ZodSymbol,
  ZodTransformer: () => ZodEffects,
  ZodTuple: () => ZodTuple,
  ZodType: () => ZodType,
  ZodUndefined: () => ZodUndefined,
  ZodUnion: () => ZodUnion,
  ZodUnknown: () => ZodUnknown,
  ZodVoid: () => ZodVoid,
  addIssueToContext: () => addIssueToContext,
  any: () => anyType,
  array: () => arrayType,
  bigint: () => bigIntType,
  boolean: () => booleanType,
  coerce: () => coerce,
  custom: () => custom,
  date: () => dateType,
  datetimeRegex: () => datetimeRegex,
  defaultErrorMap: () => en_default,
  discriminatedUnion: () => discriminatedUnionType,
  effect: () => effectsType,
  enum: () => enumType,
  function: () => functionType,
  getErrorMap: () => getErrorMap,
  getParsedType: () => getParsedType,
  instanceof: () => instanceOfType,
  intersection: () => intersectionType,
  isAborted: () => isAborted,
  isAsync: () => isAsync,
  isDirty: () => isDirty,
  isValid: () => isValid,
  late: () => late,
  lazy: () => lazyType,
  literal: () => literalType,
  makeIssue: () => makeIssue,
  map: () => mapType,
  nan: () => nanType,
  nativeEnum: () => nativeEnumType,
  never: () => neverType,
  null: () => nullType,
  nullable: () => nullableType,
  number: () => numberType,
  object: () => objectType,
  objectUtil: () => objectUtil,
  oboolean: () => oboolean,
  onumber: () => onumber,
  optional: () => optionalType,
  ostring: () => ostring,
  pipeline: () => pipelineType,
  preprocess: () => preprocessType,
  promise: () => promiseType,
  quotelessJson: () => quotelessJson,
  record: () => recordType,
  set: () => setType,
  setErrorMap: () => setErrorMap,
  strictObject: () => strictObjectType,
  string: () => stringType,
  symbol: () => symbolType,
  transformer: () => effectsType,
  tuple: () => tupleType,
  undefined: () => undefinedType,
  union: () => unionType,
  unknown: () => unknownType,
  util: () => util,
  void: () => voidType
});
var init_external = __esm({
  "node_modules/zod/v3/external.js"() {
    init_errors();
    init_parseUtil();
    init_typeAliases();
    init_util();
    init_types();
    init_ZodError();
  }
});

// node_modules/zod/index.js
var init_zod = __esm({
  "node_modules/zod/index.js"() {
    init_external();
    init_external();
  }
});

// src/metrics/contract.ts
function attemptKey(reference) {
  return JSON.stringify([reference.repository, reference.taskId, reference.runId, reference.attemptId, reference.revision]);
}
function observationKey(value, id6 = value.id, producer = value.producer.name) {
  return JSON.stringify([attemptKey(value.reference), producer, id6]);
}
var maxSourceBytes, maxObservations, activities, id, label, timestamp, duration, count, metricsReference, common, span, usage, task, observationSchema;
var init_contract = __esm({
  "src/metrics/contract.ts"() {
    "use strict";
    init_zod();
    maxSourceBytes = 16 * 1024 * 1024;
    maxObservations = 2e4;
    activities = [
      "design",
      "implementation",
      "build",
      "verification",
      "rework",
      "lifecycle",
      "tool-friction",
      "waiting",
      "human-attention"
    ];
    id = external_exports.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+#-]{0,179}$/);
    label = external_exports.string().min(1).max(180).regex(/^[^\x00-\x1f\x7f]+$/);
    timestamp = external_exports.string().datetime({ offset: true }).refine((value) => Number.isFinite(Date.parse(value)));
    duration = external_exports.number().finite().nonnegative().max(Number.MAX_SAFE_INTEGER);
    count = external_exports.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
    metricsReference = external_exports.object({
      schemaVersion: external_exports.literal(1),
      repository: id,
      taskId: id.optional(),
      runId: id,
      attemptId: id,
      revision: external_exports.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/),
      revisionRole: external_exports.enum(["base", "tested", "artifact"]).optional(),
      artifactId: id.optional(),
      milestone: id.optional(),
      project: id.optional(),
      taskType: id.optional(),
      engine: id.optional(),
      estimateBucket: external_exports.enum(["sand", "pebble", "stone", "rock", "boulder", "mountain"]).optional(),
      hardware: label.optional(),
      lane: id.optional(),
      buildMode: external_exports.enum(["full", "incremental"]).optional()
    }).strict();
    common = external_exports.object({
      schemaVersion: external_exports.literal(1),
      id,
      reference: metricsReference,
      producer: external_exports.object({ name: id, version: id }).strict(),
      confidence: external_exports.enum(["exact", "derived", "estimated", "unavailable"]),
      evidence: external_exports.object({
        id,
        authority: external_exports.enum(["captain", "runner", "provider", "operator"]).optional(),
        sha256: external_exports.string().regex(/^[0-9a-f]{64}$/).optional()
      }).strict(),
      timestamp: timestamp.optional()
    });
    span = common.extend({
      kind: external_exports.literal("span"),
      activity: external_exports.enum(activities),
      reason: id,
      outcome: external_exports.enum(["completed", "passed", "failed", "skipped", "cancelled", "interrupted", "open", "blocked", "unknown"]),
      end: timestamp.optional(),
      elapsedMs: duration.optional(),
      parentId: id.optional(),
      dependsOn: external_exports.array(id).max(64).optional(),
      dependencyRefs: external_exports.array(external_exports.object({ producer: id, id }).strict()).max(64).optional(),
      tool: id.optional(),
      flowId: id.optional(),
      wallClock: external_exports.enum(["comparable", "uncertain"]).optional(),
      timingRole: external_exports.enum(["activity", "envelope"]).optional(),
      suite: label.optional(),
      testCase: label.optional(),
      phase: id.optional(),
      sourceRunId: id.optional(),
      sourceStageId: id.optional(),
      retry: external_exports.boolean().optional(),
      resources: external_exports.object({ peakRssBytes: count.optional(), cpuMs: duration.optional() }).strict().optional(),
      counts: external_exports.object({ passed: count, failed: count, skipped: count, cancelled: count }).strict().optional()
    }).strict();
    usage = common.extend({
      kind: external_exports.literal("usage"),
      provider: id,
      model: id.optional(),
      usage: external_exports.object({
        input: count.optional(),
        output: count.optional(),
        cachedInput: count.optional(),
        cacheWrite: count.optional(),
        reasoningOutput: count.optional()
      }).strict()
    }).strict();
    task = common.extend({
      kind: external_exports.literal("task"),
      outcome: external_exports.enum(["approved-start", "accepted", "cancelled", "unfinished"])
    }).strict();
    observationSchema = external_exports.discriminatedUnion("kind", [span, usage, task]).superRefine((value, ctx) => {
      if (value.kind === "task" && !value.reference.taskId) {
        ctx.addIssue({ code: external_exports.ZodIssueCode.custom, path: ["reference", "taskId"], message: "task boundaries require a known task identity" });
      }
      if (value.kind !== "span") return;
      if (value.end && (!value.timestamp || Date.parse(value.end) < Date.parse(value.timestamp))) {
        ctx.addIssue({ code: external_exports.ZodIssueCode.custom, path: ["end"], message: "span end must follow its known start" });
      }
      if (value.activity === "human-attention" && value.evidence.authority !== "operator") {
        ctx.addIssue({ code: external_exports.ZodIssueCode.custom, path: ["evidence"], message: "human attention requires explicit operator evidence" });
      }
      if (value.outcome === "open" && value.end) {
        ctx.addIssue({ code: external_exports.ZodIssueCode.custom, path: ["end"], message: "an open span has no end" });
      }
    });
  }
});

// src/release-intent.ts
var init_release_intent = __esm({
  "src/release-intent.ts"() {
    "use strict";
  }
});

// src/authority.ts
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { link, mkdir, readFile, readdir, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
function decodeKey(value) {
  const normalized = value.trim(), decoded = Buffer.from(normalized, "base64");
  if (decoded.length !== 32 || decoded.toString("base64") !== normalized) throw new Error("Captain authority key must decode to exactly 32 bytes");
  return decoded;
}
async function readAuthorizedReadOnly(root, bucket2, id6, readText = (file) => readFile(file, "utf8")) {
  const secret = decodeKey(await readText(path.join(root, "authority.key"), "key"));
  const envelope = JSON.parse(await readText(path.join(root, bucket2, safe(id6) + ".json"), "envelope"));
  if (typeof envelope.tag !== "string" || !/^[0-9a-f]{64}$/i.test(envelope.tag)) throw new Error("Captain authority tag is invalid");
  const expected = Buffer.from(tag(envelope.payload, secret), "hex"), actual = Buffer.from(envelope.tag, "hex");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new Error("Captain authority tag is invalid");
  return envelope.payload;
}
var tag, safe;
var init_authority = __esm({
  "src/authority.ts"() {
    "use strict";
    init_release_intent();
    tag = (payload, secret) => createHmac("sha256", secret).update(JSON.stringify(payload)).digest("hex");
    safe = (id6) => {
      if (!/^[a-zA-Z0-9_-]+$/.test(id6)) throw new Error("unsafe id");
      return id6;
    };
  }
});

// src/metrics/dependencies.ts
function validParents(timed, lookup, diagnostic) {
  const parents = /* @__PURE__ */ new Map();
  for (const node of timed) {
    if (!node.span.parentId || node.span.timingRole === "envelope") continue;
    const parent = lookup.get(observationKey(node.span, node.span.parentId));
    if (!parent || parent === node) {
      diagnostic("missing-or-invalid-parent", node.span.evidence.id);
      continue;
    }
    if (parent.span.timingRole === "envelope" || parent.span.flowId !== node.span.flowId) continue;
    if (node.interval && parent.interval) {
      if (node.interval[0] < parent.interval[0] || node.interval[1] > parent.interval[1]) {
        diagnostic("child-outside-parent", node.span.evidence.id);
        continue;
      }
    } else if (node.span.activity !== parent.span.activity || node.elapsed === void 0 || parent.elapsed === void 0) {
      continue;
    } else if (node.elapsed > parent.elapsed) {
      diagnostic("child-exceeds-parent", node.span.evidence.id);
      continue;
    }
    parents.set(node.key, parent.key);
  }
  const visited = /* @__PURE__ */ new Set();
  for (const key2 of parents.keys()) {
    const chain = /* @__PURE__ */ new Set();
    let current = key2;
    while (current && !visited.has(current) && !chain.has(current)) {
      chain.add(current);
      current = parents.get(current);
    }
    if (current && chain.has(current)) {
      diagnostic("cyclic-parents", lookup.get(current)?.span.evidence.id);
      while (parents.has(current)) {
        const next = parents.get(current);
        parents.delete(current);
        current = next;
      }
    }
    for (const entry2 of chain) visited.add(entry2);
  }
  return parents;
}
function dependencyTime(timed, lookup, diagnostic) {
  const edges = /* @__PURE__ */ new Map();
  const indegree = new Map(timed.map((value) => [value.key, 0]));
  for (const node of timed) {
    const keys = /* @__PURE__ */ new Set([
      ...(node.span.dependsOn ?? []).map((id6) => observationKey(node.span, id6)),
      ...(node.span.dependencyRefs ?? []).map((ref2) => observationKey(node.span, ref2.id, ref2.producer))
    ]);
    for (const key2 of keys) {
      const dependency = lookup.get(key2);
      if (!dependency?.interval || !node.interval || dependency === node || dependency.interval[1] > node.interval[0] || dependency.span.confidence === "estimated" || node.span.confidence === "estimated") {
        diagnostic("unverified-dependency", node.span.evidence.id);
        continue;
      }
      const next = edges.get(dependency.key) ?? [];
      next.push(node.key);
      edges.set(dependency.key, next);
      indegree.set(node.key, indegree.get(node.key) + 1);
    }
  }
  const queue = timed.filter((node) => indegree.get(node.key) === 0);
  const longest = /* @__PURE__ */ new Map();
  let observed = null;
  for (let index = 0; index < queue.length; index++) {
    const node = queue[index];
    const blocked = node.span.activity === "waiting" && node.span.outcome === "blocked" ? node.elapsed ?? 0 : 0;
    const chain = (longest.get(node.key) ?? 0) + blocked;
    for (const next of edges.get(node.key) ?? []) {
      observed = Math.max(observed ?? 0, chain);
      longest.set(next, Math.max(longest.get(next) ?? 0, chain));
      const pending = indegree.get(next) - 1;
      indegree.set(next, pending);
      if (!pending) queue.push(lookup.get(next));
    }
  }
  if (queue.length !== timed.length) diagnostic("cyclic-dependencies");
  return { blockedCriticalPathMs: null, observedBlockedDependencyChainMs: observed };
}
var init_dependencies = __esm({
  "src/metrics/dependencies.ts"() {
    "use strict";
    init_contract();
  }
});

// src/metrics/intervals.ts
function distribution(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const sampleCount = sorted.length;
  const middle = Math.floor(sampleCount / 2);
  return {
    sampleCount,
    totalMs: sampleCount ? sorted.reduce((sum, value) => sum + value, 0) : null,
    medianMs: !sampleCount ? null : sampleCount % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2,
    maxMs: sorted.at(-1) ?? null,
    p95Ms: sampleCount >= 20 ? sorted[Math.ceil(sampleCount * 0.95) - 1] : null,
    p99Ms: sampleCount >= 100 ? sorted[Math.ceil(sampleCount * 0.99) - 1] : null
  };
}
function union(intervals) {
  const merged = [];
  for (const [start, end] of [...intervals].sort((a, b) => a[0] - b[0] || a[1] - b[1])) {
    const last = merged.at(-1);
    if (!last || start > last[1]) merged.push([start, end]);
    else last[1] = Math.max(last[1], end);
  }
  return merged;
}
function intervalLength(intervals) {
  return intervals.reduce((sum, [start, end]) => sum + end - start, 0);
}
function subtract(interval2, covered) {
  const [start, end] = interval2;
  const remaining = [];
  let cursor = start;
  for (const [left, right] of union(covered)) {
    if (left > cursor) remaining.push([cursor, left]);
    cursor = Math.max(cursor, right);
  }
  if (end > cursor) remaining.push([cursor, end]);
  return remaining;
}
function timeSpan(span2, diagnostic) {
  const result = { span: span2, key: observationKey(span2) };
  if (span2.confidence === "unavailable" || span2.confidence === "estimated") return result;
  result.elapsed = span2.elapsedMs;
  if (!span2.timestamp || !span2.end || span2.wallClock === "uncertain") return result;
  const start = Date.parse(span2.timestamp), end = Date.parse(span2.end);
  if (span2.elapsedMs !== void 0 && Math.abs(end - start - span2.elapsedMs) > 2) {
    diagnostic("clock-disagreement", span2.evidence.id);
    return result;
  }
  result.interval = [start, end];
  result.elapsed ??= end - start;
  return result;
}
var init_intervals = __esm({
  "src/metrics/intervals.ts"() {
    "use strict";
    init_contract();
  }
});

// src/metrics/accounting.ts
function wallTotals(points, totals) {
  const activeKnown = activities.some((activity) => active(activity) && totals[activity].wallSamples);
  let activeWallMs = activeKnown ? 0 : null, overlapMs = activeKnown ? 0 : null;
  let waitingOverlapWithWorkMs = totals.waiting.wallSamples && activeKnown ? 0 : null;
  const open7 = /* @__PURE__ */ new Map();
  let previous = 0;
  for (const { at, activity, change } of points.sort((a, b) => a.at - b.at)) {
    const elapsed2 = at - previous;
    if (elapsed2 && open7.size) {
      let activeCount = 0;
      for (const [name, concurrent] of open7) if (active(name)) activeCount += concurrent;
      if (activeCount) activeWallMs += elapsed2;
      if (activeCount > 1) overlapMs += elapsed2;
      if (activeCount && open7.has("waiting")) waitingOverlapWithWorkMs += elapsed2;
      if (open7.size === 1) totals[open7.keys().next().value].exclusiveMs += elapsed2;
    }
    const count5 = (open7.get(activity) ?? 0) + change;
    if (count5) open7.set(activity, count5);
    else open7.delete(activity);
    previous = at;
  }
  return { activeWallMs, overlapMs, waitingOverlapWithWorkMs };
}
function accountSpans(spans, diagnostic) {
  const timed = spans.map((span2) => timeSpan(span2, diagnostic));
  const lookup = new Map(timed.map((value) => [value.key, value]));
  const covered = /* @__PURE__ */ new Map();
  const untimedChildren = /* @__PURE__ */ new Set();
  for (const [childKey, parentKey] of validParents(timed, lookup, diagnostic)) {
    const child = lookup.get(childKey), parent = lookup.get(parentKey);
    if (child.interval && parent.interval) {
      const intervals = covered.get(parentKey) ?? [];
      intervals.push(child.interval);
      covered.set(parentKey, intervals);
    } else {
      untimedChildren.add(childKey);
    }
  }
  const totals = Object.fromEntries(activities.map((activity) => [activity, {
    observed: 0,
    wallSamples: 0,
    elapsedSamples: 0,
    inclusiveMs: null,
    exclusiveMs: null,
    processMs: null
  }]));
  const points = [];
  const inclusive = /* @__PURE__ */ new Map();
  const processBySpan = /* @__PURE__ */ new Map();
  let processMs = null;
  for (const node of timed) {
    if (node.span.timingRole === "envelope") continue;
    const activity = node.span.activity;
    const total = totals[activity];
    total.observed++;
    if (node.elapsed !== void 0) total.elapsedSamples++;
    if (node.interval) {
      total.wallSamples++;
      const intervals = inclusive.get(activity) ?? [];
      intervals.push(node.interval);
      inclusive.set(activity, intervals);
    }
    const clipped = union(covered.get(node.key) ?? []);
    if (node.elapsed !== void 0 && !untimedChildren.has(node.key)) {
      const elapsed2 = Math.max(0, node.elapsed - intervalLength(clipped));
      processBySpan.set(node.key, elapsed2);
      total.processMs = (total.processMs ?? 0) + elapsed2;
      if (active(activity)) processMs = (processMs ?? 0) + elapsed2;
    }
    if (node.interval) {
      for (const [start, end] of subtract(node.interval, clipped)) {
        points.push({ at: start, activity, change: 1 }, { at: end, activity, change: -1 });
      }
    }
  }
  for (const [activity, intervals] of inclusive) {
    totals[activity].inclusiveMs = intervalLength(union(intervals));
    totals[activity].exclusiveMs = 0;
  }
  return {
    activities: totals,
    processMs,
    ...wallTotals(points, totals),
    explicitHumanMs: totals["human-attention"].processMs,
    ...dependencyTime(timed, lookup, diagnostic),
    unknownWallSpans: timed.filter((value) => !value.interval && value.span.timingRole !== "envelope").length,
    unknownElapsedSpans: timed.filter((value) => value.elapsed === void 0).length,
    timed,
    processBySpan
  };
}
var active;
var init_accounting = __esm({
  "src/metrics/accounting.ts"() {
    "use strict";
    init_contract();
    init_dependencies();
    init_intervals();
    active = (activity) => activity !== "waiting" && activity !== "human-attention";
  }
});

// src/metrics/summaries.ts
function group(values, key2) {
  const buckets = /* @__PURE__ */ new Map();
  for (const value of values) {
    const name = key2(value);
    const existing = buckets.get(name) ?? [];
    existing.push(value);
    buckets.set(name, existing);
  }
  return [...buckets].sort(([a], [b]) => a.localeCompare(b));
}
function evidenceIds(values) {
  return [...new Set(values.map((value) => value.evidence.id))].sort();
}
function usageSummary(usage2) {
  const fields2 = ["input", "output", "cachedInput", "cacheWrite", "reasoningOutput"];
  return group(usage2, (value) => JSON.stringify([value.provider, value.model ?? null])).map(([, values]) => {
    const { provider, model } = values[0];
    return {
      provider,
      model: model ?? null,
      observations: values.length,
      evidence: evidenceIds(values),
      tokens: Object.fromEntries(fields2.map((field) => {
        const samples = values.filter((value) => value.confidence === "exact" || value.confidence === "derived").flatMap((value) => value.usage[field] === void 0 ? [] : [value.usage[field]]);
        const total = samples.reduce((sum, value) => sum + value, 0);
        return [field, {
          observed: samples.length,
          missing: values.length - samples.length,
          tokens: samples.length && Number.isSafeInteger(total) ? total : null,
          overflow: !Number.isSafeInteger(total)
        }];
      })),
      equivalentCost: null,
      actualExpense: null
    };
  });
}
function workload(span2) {
  const ref2 = span2.reference;
  return {
    repository: ref2.repository,
    revision: ref2.revision,
    project: ref2.project ?? null,
    taskType: ref2.taskType ?? null,
    estimateBucket: ref2.estimateBucket ?? null,
    engine: ref2.engine ?? null,
    hardware: ref2.hardware ?? null,
    lane: ref2.lane ?? null,
    buildMode: ref2.buildMode ?? null,
    tool: span2.tool ?? null,
    producer: span2.producer
  };
}
function summarizeVerification(timing) {
  const verification = timing.filter(({ span: span2 }) => span2.activity === "verification" || span2.activity === "build");
  const buckets = group(verification, ({ span: span2 }) => JSON.stringify([
    workload(span2),
    span2.activity,
    span2.suite ?? null,
    span2.testCase ?? null,
    span2.phase ?? null,
    span2.timingRole ?? "activity"
  ]));
  return buckets.map(([, values]) => {
    const { span: span2 } = values[0];
    return {
      workload: workload(span2),
      activity: span2.activity,
      suite: span2.suite ?? null,
      testCase: span2.testCase ?? null,
      phase: span2.phase ?? null,
      timingRole: span2.timingRole ?? "activity",
      population: values.length,
      timing: distribution(values.flatMap((value) => value.elapsed === void 0 ? [] : [value.elapsed])),
      outcomes: Object.fromEntries(group(values, (value) => value.span.outcome).map(([outcome, group3]) => [outcome, group3.length])),
      retries: values.filter((value) => value.span.retry).length,
      evidence: evidenceIds(values.map((value) => value.span))
    };
  }).sort((a, b) => (b.timing.totalMs ?? -1) - (a.timing.totalMs ?? -1));
}
function summarizeBottlenecks(timing) {
  const candidates = timing.filter(({ span: span2 }) => span2.timingRole !== "envelope" && ["verification", "build", "waiting", "tool-friction", "rework"].includes(span2.activity));
  const buckets = group(candidates, ({ span: span2 }) => JSON.stringify([workload(span2), span2.activity, span2.reason]));
  const ranked = buckets.map(([, values]) => {
    const { span: span2 } = values[0];
    return {
      activity: span2.activity,
      reason: span2.reason,
      workload: workload(span2),
      recurrence: values.length,
      timing: distribution(values.flatMap((value) => value.process === void 0 ? [] : [value.process])),
      retries: values.filter((value) => value.span.retry).length,
      criticalPathMs: null,
      confidence: [...new Set(values.map((value) => value.span.confidence))].sort(),
      evidence: evidenceIds(values.map((value) => value.span))
    };
  }).sort((a, b) => (b.timing.totalMs ?? -1) - (a.timing.totalMs ?? -1) || b.recurrence - a.recurrence);
  const totals = /* @__PURE__ */ new Map();
  const cumulative = /* @__PURE__ */ new Map();
  for (const row of ranked) {
    const key2 = JSON.stringify(row.workload);
    totals.set(key2, (totals.get(key2) ?? 0) + (row.timing.totalMs ?? 0));
  }
  return ranked.map((row) => {
    const key2 = JSON.stringify(row.workload);
    const total = totals.get(key2);
    const next = (cumulative.get(key2) ?? 0) + (row.timing.totalMs ?? 0);
    cumulative.set(key2, next);
    return { ...row, cumulativeShareOfMeasuredBurden: total && row.timing.totalMs !== null ? next / total : null };
  });
}
function summarizeActivity(timing) {
  const activity = timing.filter(({ span: span2 }) => span2.timingRole !== "envelope");
  const dimension = (name, key2) => group(activity, (value) => JSON.stringify([key2(value), value.span.activity])).map(([bucket2, values]) => ({
    dimension: name,
    key: bucket2,
    population: values.length,
    retries: values.filter((value) => value.span.retry).length,
    process: distribution(values.flatMap((value) => value.process ?? []))
  }));
  return [
    ...dimension("tool", (value) => value.span.tool ?? "unknown"),
    ...dimension("dayUtc", (value) => value.span.timestamp?.slice(0, 10) ?? "unknown"),
    ...dimension("repository", (value) => value.span.reference.repository),
    ...dimension("project", (value) => value.span.reference.project ?? "unknown"),
    ...dimension("milestone", (value) => value.span.reference.milestone ?? "unknown")
  ];
}
var init_summaries = __esm({
  "src/metrics/summaries.ts"() {
    "use strict";
    init_intervals();
  }
});

// src/metrics/aggregate.ts
function isSpanClosure(open7, closed) {
  if (open7.kind !== "span" || closed.kind !== "span" || open7.outcome !== "open" || closed.outcome === "open" || !open7.timestamp || !closed.timestamp || closed.end === void 0 && closed.elapsedMs === void 0 || open7.elapsedMs !== void 0) return false;
  if (open7.timestamp !== closed.timestamp && open7.producer.name !== "captain-metrics-capture") return false;
  const facts = (span2) => {
    const { outcome, timestamp: timestamp7, end, elapsedMs, evidence: evidence2, wallClock, ...identity } = span2;
    return JSON.stringify({
      ...identity,
      authority: evidence2.authority,
      wallClock: span2.producer.name === "captain-metrics-capture" ? void 0 : wallClock
    });
  };
  return facts(open7) === facts(closed);
}
function normalizeObservations(input, diagnostic) {
  if (input.length > maxObservations) throw new Error("observation limit exceeded");
  const records2 = /* @__PURE__ */ new Map();
  for (const candidate of input) {
    const result = observationSchema.safeParse(candidate);
    if (!result.success) {
      diagnostic("invalid-observation");
      continue;
    }
    const observation = result.data;
    if (observation.timestamp) observation.timestamp = new Date(observation.timestamp).toISOString();
    if (observation.kind === "span" && observation.end) observation.end = new Date(observation.end).toISOString();
    const key2 = observation.kind === "usage" ? JSON.stringify([observation.producer.name, observation.id]) : observationKey(observation);
    const facts = JSON.stringify({ ...observation, evidence: { authority: observation.evidence.authority } });
    const variants = records2.get(key2) ?? /* @__PURE__ */ new Map();
    const prior = variants.get(facts);
    if (!prior) variants.set(facts, { observation, occurrences: 1 });
    else {
      prior.occurrences++;
      if (JSON.stringify(observation.evidence) < JSON.stringify(prior.observation.evidence)) prior.observation = observation;
    }
    records2.set(key2, variants);
  }
  const observations = [];
  let duplicates = 0, conflictedIdentities = 0;
  for (const [, variants] of [...records2].sort(([a], [b]) => a.localeCompare(b))) {
    const states = [...variants.values()];
    const [first, second] = states;
    duplicates += states.reduce((total, state) => total + state.occurrences - 1, 0);
    if (states.length === 1) observations.push(first.observation);
    else if (states.length === 2 && isSpanClosure(first.observation, second.observation)) observations.push(second.observation);
    else if (states.length === 2 && isSpanClosure(second.observation, first.observation)) observations.push(first.observation);
    else {
      conflictedIdentities++;
      diagnostic("producer-identity-conflict", states.map((state) => state.observation.evidence.id).sort()[0]);
    }
  }
  return { observations, duplicates, conflictedIdentities };
}
function taskStatus(values, diagnostic) {
  const boundaries = values.filter((value) => value.kind === "task" && value.evidence.authority === "captain" && value.confidence === "exact");
  const start = boundaries.filter((value) => value.outcome === "approved-start").flatMap((value) => value.timestamp ?? []).sort()[0];
  const accepted = boundaries.filter((value) => value.outcome === "accepted");
  const acceptance2 = [...accepted].sort((a, b) => (a.timestamp ?? "\uFFFF").localeCompare(b.timestamp ?? "\uFFFF"))[0];
  const finish = acceptance2?.timestamp;
  const cancelled = boundaries.find((value) => value.outcome === "cancelled");
  let leadMs = null;
  if (start && finish) {
    const elapsed2 = Date.parse(finish) - Date.parse(start);
    if (elapsed2 >= 0) leadMs = elapsed2;
    else diagnostic("reversed-task-boundaries", accepted[0].evidence.id);
  }
  return {
    outcome: accepted.length ? "accepted" : cancelled ? "cancelled" : "unfinished",
    startedAt: start ?? null,
    acceptedAt: finish ?? null,
    leadMs,
    terminalReference: (acceptance2 ?? cancelled)?.reference ?? null
  };
}
function taskSummary(values, diagnostic) {
  const reference = values[0].reference;
  const spans = values.filter((value) => value.kind === "span");
  const records2 = [...values].sort((a, b) => (a.timestamp ?? "\uFFFF").localeCompare(b.timestamp ?? "\uFFFF"));
  const { timed, processBySpan, ...totals } = accountSpans(spans, diagnostic);
  return {
    timeline: records2,
    timing: timed.map(({ span: span2, elapsed: elapsed2, key: key2 }) => ({ span: span2, elapsed: elapsed2, process: processBySpan.get(key2) })),
    summary: {
      repository: reference.repository,
      taskId: reference.taskId,
      ...taskStatus(values, diagnostic),
      ...totals,
      observations: values.length,
      attempts: group(values, (value) => JSON.stringify([value.reference.runId, value.reference.attemptId])).length,
      retries: spans.filter((span2) => span2.retry).length
    }
  };
}
function rollups(tasks) {
  const cohorts = {};
  for (const task2 of tasks) {
    const refs = task2.timeline.map((value) => value.reference);
    const stratum = (ref2) => JSON.stringify([
      ref2.repository,
      ref2.revision,
      ref2.taskType ?? null,
      ref2.engine ?? null,
      ref2.estimateBucket ?? null,
      ref2.hardware ?? null,
      ref2.lane ?? null,
      ref2.buildMode ?? null
    ]);
    const strata = refs.map(stratum);
    const dimensions = {
      repository: [task2.summary.repository],
      project: refs.flatMap((ref2) => ref2.project ?? []),
      milestone: refs.flatMap((ref2) => ref2.milestone ?? []),
      approvedStartDayUtc: [task2.summary.startedAt?.slice(0, 10) ?? "unknown"],
      tool: task2.timing.map((value) => value.span.tool ?? "unknown"),
      stratum: strata
    };
    for (const [dimension, keys] of Object.entries(dimensions)) {
      const bucket2 = cohorts[dimension] ??= /* @__PURE__ */ new Map();
      for (const key2 of new Set(keys.length ? keys : ["unknown"])) {
        const members = bucket2.get(key2) ?? [];
        members.push(task2);
        bucket2.set(key2, members);
      }
    }
  }
  return Object.fromEntries(Object.entries(cohorts).map(([dimension, bucket2]) => [
    dimension,
    [...bucket2].sort(([a], [b]) => a.localeCompare(b)).map(([key2, members]) => ({
      key: key2,
      population: members.length,
      ...cohortResults(dimension, key2, members)
    }))
  ]));
}
function cohortResults(dimension, key2, members) {
  const qualify = (value) => {
    const ref2 = value.summary.terminalReference;
    if (dimension !== "stratum") return true;
    if (!ref2) return false;
    return key2 === JSON.stringify([
      ref2.repository,
      ref2.revision,
      ref2.taskType ?? null,
      ref2.engine ?? null,
      ref2.estimateBucket ?? null,
      ref2.hardware ?? null,
      ref2.lane ?? null,
      ref2.buildMode ?? null
    ]);
  };
  const outcomes = members.filter(qualify);
  const accepted = outcomes.filter((value) => value.summary.outcome === "accepted");
  const cancelled = outcomes.filter((value) => value.summary.outcome === "cancelled");
  return {
    accepted: accepted.length,
    cancelled: cancelled.length,
    unfinished: members.filter((value) => value.summary.outcome === "unfinished").length,
    terminalInAnotherStratum: members.length - outcomes.length - (dimension === "stratum" ? members.filter((value) => value.summary.outcome === "unfinished").length : 0),
    leadTime: distribution(accepted.flatMap((value) => value.summary.leadMs ?? []))
  };
}
function aggregateMetrics(input, authenticatedCaptain = []) {
  const issues = /* @__PURE__ */ new Map();
  const diagnostic = (code, evidence2) => {
    const item = issues.get(code) ?? { code, count: 0, evidence: [] };
    item.count++;
    if (evidence2 && item.evidence.length < 10 && !item.evidence.includes(evidence2)) item.evidence.push(evidence2);
    issues.set(code, item);
  };
  const portable = input.filter((value) => !(value && typeof value === "object" && "kind" in value && value.kind === "task"));
  const trustedMarkers = new Map(authenticatedCaptain.filter((value) => value.kind === "task").map((value) => [observationKey(value), value]));
  const unverifiedTaskBoundaries = input.filter((value) => {
    if (!(value && typeof value === "object" && "kind" in value && value.kind === "task")) return false;
    const parsed = observationSchema.safeParse(value);
    if (!parsed.success || parsed.data.kind !== "task") return true;
    const trusted = trustedMarkers.get(observationKey(parsed.data));
    return trusted?.outcome !== parsed.data.outcome || trusted.timestamp !== parsed.data.timestamp;
  }).length;
  const { observations, duplicates, conflictedIdentities } = normalizeObservations([...portable, ...authenticatedCaptain], diagnostic);
  const tasks = group(
    observations.filter((value) => value.reference.taskId !== void 0),
    (value) => JSON.stringify([value.reference.repository, value.reference.taskId])
  ).map(([, task2]) => taskSummary(task2, diagnostic));
  const unassociated = group(
    observations.filter((value) => value.reference.taskId === void 0),
    (value) => JSON.stringify([value.reference.repository, value.reference.runId])
  ).map(([, workload2]) => taskSummary(workload2, diagnostic));
  const timing = [...tasks, ...unassociated].flatMap((task2) => task2.timing);
  return {
    schemaVersion: 1,
    association: "pending",
    observationCount: observations.length,
    duplicates,
    conflictedIdentities,
    unverifiedTaskBoundaries,
    diagnostics: [...issues.values()].sort((a, b) => a.code.localeCompare(b.code)),
    tasks: tasks.map(({ summary, timeline }) => ({ ...summary, timeline })),
    unassociated: unassociated.map(({ summary, timeline }) => ({ ...summary, timeline })),
    rollups: rollups(tasks),
    activityRollups: summarizeActivity(timing),
    bottlenecks: summarizeBottlenecks(timing),
    verification: summarizeVerification(timing),
    usage: usageSummary(observations.filter((value) => value.kind === "usage"))
  };
}
var init_aggregate = __esm({
  "src/metrics/aggregate.ts"() {
    "use strict";
    init_accounting();
    init_contract();
    init_intervals();
    init_summaries();
  }
});

// src/run-validation.ts
import { createHash as createHash5 } from "node:crypto";
import path4 from "node:path";
function executionHead(run2) {
  return run2.continuityState?.head ?? run2.accountedCommit?.head ?? run2.committedState?.head ?? run2.baseHead;
}
function assertRunRevisionTransition(previous, current) {
  assertRevisionTransition(previous, current, false);
}
function assertRevisionTransition(previous, current, ownershipOnly) {
  if (!previous) {
    if (current.schemaVersion !== 1 || current.documentationScope || current.accountedCommit) throw new Error("initial signed run must use ordinary schema before documentation classification or commit accounting");
    return;
  }
  const scope = current.documentationScope;
  const scopeVersion = scope?.schemaVersion;
  const hydration = scope && "verifiedUnityHydration" in scope ? scope.verifiedUnityHydration : void 0;
  const historicalHydration = ownershipOnly && scopeVersion === 2 && typeof hydration === "object" && hydration !== null && "schemaVersion" in hydration && hydration.schemaVersion === 1;
  const recognizedScope = scopeVersion === 1 && (!ownershipOnly || hydration === void 0) || historicalHydration;
  const documentationMigration = previous.schemaVersion === 1 && current.schemaVersion === 2 && previous.phase === "tdd_red" && current.phase === "implement" && previous.status === "running" && current.status === "running" && !previous.documentationScope && scope !== void 0 && recognizedScope && scope.expectedHead === executionHead(previous) && scope.policySha256 === digest3(JSON.stringify(previous.policy)) && scope.sessionId === previous.sessionId && scope.turnId === previous.turnId && current.sessionId === previous.sessionId && current.turnId === previous.turnId && current.activationToken === previous.activationToken && current.sessionLeaseId === previous.sessionLeaseId && current.sessionLeaseToken === previous.sessionLeaseToken && current.evidence.length === previous.evidence.length + 1 && JSON.stringify(current.evidence.slice(0, -1)) === JSON.stringify(previous.evidence) && JSON.stringify(current.evidence.at(-1)) === JSON.stringify({ kind: "documentation_scope", ...scope });
  if (![1, 2].includes(current.schemaVersion) || current.schemaVersion === 2 !== Boolean(scope) || ownershipOnly && current.schemaVersion === 2 && !recognizedScope || previous.schemaVersion !== current.schemaVersion && !documentationMigration)
    throw new Error("signed run documentation schema transition is invalid");
  const stable = (run2) => ({
    runId: run2.runId,
    operationToken: run2.operationToken,
    intentId: run2.intentId,
    taskId: run2.taskId,
    objective: run2.objective,
    projectRoot: path4.resolve(run2.projectRoot),
    worktreePath: path4.resolve(run2.worktreePath),
    baseHead: run2.baseHead,
    branch: run2.branch,
    targetBranch: run2.targetBranch,
    commonGitDir: path4.resolve(run2.commonGitDir),
    gitDir: path4.resolve(run2.gitDir),
    profile: run2.profile,
    visualRequired: run2.visualRequired,
    startedAt: run2.startedAt,
    policy: run2.policy
  });
  if (JSON.stringify(stable(previous)) !== JSON.stringify(stable(current))) throw new Error("signed run immutable binding changed across revisions");
  if (previous.documentationScope !== void 0 && JSON.stringify(previous.documentationScope) !== JSON.stringify(current.documentationScope)) throw new Error("signed run immutable documentation scope changed across revisions");
  if (previous.taskTicket !== void 0 && JSON.stringify(previous.taskTicket) !== JSON.stringify(current.taskTicket)) throw new Error("signed run immutable task ticket binding changed across revisions");
  if (current.accountedCommit && (current.phase !== "implement" || current.status === "green"))
    throw new Error("an accounted dirty commit cannot replace a clean proof snapshot");
  if (current.accountedCommit && JSON.stringify(current.accountedCommit) !== JSON.stringify(previous.accountedCommit)) {
    const pending = previous.preparedCommit, receipt = current.terminalCommit;
    if (!pending || current.accountedCommit.head !== pending.candidate || current.accountedCommit.tree !== pending.tree || receipt?.candidate !== pending.candidate || !receipt.dirtyRecovery || receipt.commit.clean || receipt.commit.commitCount !== current.accountedCommit.commitCount || JSON.stringify(previous.committedState) !== JSON.stringify(current.committedState))
      throw new Error("signed dirty commit accounting changed outside its prepared transaction");
  }
}
var digest3;
var init_run_validation = __esm({
  "src/run-validation.ts"() {
    "use strict";
    digest3 = (value) => createHash5("sha256").update(value).digest("hex");
  }
});

// src/begin-diagnostics.ts
var init_begin_diagnostics = __esm({
  "src/begin-diagnostics.ts"() {
    "use strict";
    init_run_validation();
  }
});

// src/begin-diagnostic-adapter.ts
var init_begin_diagnostic_adapter = __esm({
  "src/begin-diagnostic-adapter.ts"() {
    "use strict";
    init_authority();
    init_begin_diagnostics();
  }
});

// src/session-interruption.ts
import { execFile } from "node:child_process";
import { promisify } from "node:util";
var exec;
var init_session_interruption = __esm({
  "src/session-interruption.ts"() {
    "use strict";
    exec = promisify(execFile);
  }
});

// src/validation.ts
var init_validation = __esm({
  "src/validation.ts"() {
    "use strict";
  }
});

// src/bookkeeping.ts
var init_bookkeeping = __esm({
  "src/bookkeeping.ts"() {
    "use strict";
  }
});

// src/intent-display.ts
var init_intent_display = __esm({
  "src/intent-display.ts"() {
    "use strict";
  }
});

// src/dependency-preparation.ts
import { execFile as execFile2 } from "node:child_process";
import { promisify as promisify2 } from "node:util";
var invoke;
var init_dependency_preparation = __esm({
  "src/dependency-preparation.ts"() {
    "use strict";
    init_workspace();
    invoke = promisify2(execFile2);
  }
});

// src/output-retention.ts
var init_output_retention = __esm({
  "src/output-retention.ts"() {
    "use strict";
    init_workspace();
  }
});

// src/lifecycle-storage.ts
var init_lifecycle_storage = __esm({
  "src/lifecycle-storage.ts"() {
    "use strict";
  }
});

// src/lfs.ts
import { createHash as createHash6, randomUUID as randomUUID3 } from "node:crypto";
import { constants as constants2 } from "node:fs";
function checkedPointer(value) {
  if (!value || !/^[0-9a-f]{64}$/.test(value.oid) || !Number.isSafeInteger(value.size) || value.size < 0) throw new Error("invalid Git LFS object pointer");
  if (value.size === 0 && value.oid !== emptyOid) throw new Error("invalid Git LFS empty object hash");
  return { oid: value.oid, size: value.size };
}
function parseLfsPointer(bytes) {
  if (!bytes.length || !bytes.subarray(0, 8).equals(Buffer.from("version "))) return null;
  const probe = bytes.subarray(0, pointerLimit).toString("utf8");
  if (!probe.startsWith("version https://") && !probe.startsWith("version http://") && !probe.includes("\noid sha256:")) return null;
  if (bytes.length >= pointerLimit) throw new Error("Git LFS pointer exceeds its size limit");
  let value;
  try {
    value = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new Error("invalid Git LFS pointer encoding");
  }
  const match = /^version ([^\r\n]+)\noid sha256:([0-9a-f]{64})\nsize (0|[1-9][0-9]*)\n$/.exec(value);
  if (!match) throw new Error("malformed or unsupported Git LFS pointer or extension");
  if (match[1] !== currentVersion && match[1] !== legacyVersion && match[1] !== alphaVersion) throw new Error("unsupported Git LFS pointer version");
  return checkedPointer({ oid: match[2], size: Number(match[3]) });
}
var currentVersion, legacyVersion, alphaVersion, emptyOid, pointerLimit, noFollow;
var init_lfs = __esm({
  "src/lfs.ts"() {
    "use strict";
    currentVersion = "https://git-lfs.github.com/spec/v1";
    legacyVersion = "https://hawser.github.com/spec/v1";
    alphaVersion = "http://git-media.io/v/2";
    emptyOid = createHash6("sha256").update(Buffer.alloc(0)).digest("hex");
    pointerLimit = 1024;
    noFollow = typeof constants2.O_NOFOLLOW === "number" ? constants2.O_NOFOLLOW : 0;
  }
});

// src/git-safe-status.ts
import { spawn } from "node:child_process";
import { createHash as createHash7 } from "node:crypto";
import { constants as fsConstants } from "node:fs";
import { lstat as lstat2, mkdir as mkdir4, mkdtemp, open as open4, readFile as readFile2, readdir as readdir2, realpath as realpath3, rename as rename2, rm, unlink as unlink4, utimes, writeFile as writeFile2 } from "node:fs/promises";
import { tmpdir } from "node:os";
import path5 from "node:path";
function assertMergeTreeGitVersion(value) {
  const match = /^git version (\d+)\.(\d+)\.(\d+)(?:\.[^\s]+)?\s*$/.exec(value);
  if (!match) throw new Error("cannot verify Git version; isolated LFS merge requires Git 2.43 or newer");
  const major = Number(match[1]), minor = Number(match[2]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || major < 2 || major === 2 && minor < 43) throw new Error("isolated LFS merge requires Git 2.43 or newer");
}
function utf8(value) {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(value);
  } catch {
    throw new Error("Git paths or attributes are not valid UTF-8");
  }
}
function safeEnvironment() {
  const env = { ...process.env };
  for (const key2 of Object.keys(env)) if (/^GIT_/i.test(key2) || key2 === "PLUGIN_DATA" || key2 === "CAPTAIN_PLUGIN_DATA") delete env[key2];
  return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", GIT_NO_REPLACE_OBJECTS: "1", GIT_NO_LAZY_FETCH: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_ATTR_NOSYSTEM: "1" };
}
async function invokeResult(args, cwd, env, input) {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd, env, windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    const out = [], err = [];
    let length = 0, errorLength = 0, overflow = false;
    child.stdout.on("data", (part) => {
      length += part.length;
      if (length > maxOutput) {
        overflow = true;
        child.kill();
      } else out.push(part);
    });
    child.stderr.on("data", (part) => {
      errorLength += part.length;
      if (errorLength <= 1024 * 1024) err.push(part);
    });
    child.once("error", reject);
    child.once("close", (code) => {
      if (overflow) reject(new Error("isolated Git output exceeds its bounded limit"));
      else if (code === null) reject(new Error("isolated Git terminated without an exit status"));
      else resolve({ status: code, output: Buffer.concat(out), error: Buffer.concat(err).toString("utf8").trim() });
    });
    child.stdin.on("error", () => {
    });
    child.stdin.end(input);
  });
}
async function invoke2(args, cwd, env, input) {
  const result = await invokeResult(args, cwd, env, input);
  if (result.status !== 0) throw new Error(`isolated Git ${args.at(-1) ?? "command"} failed: ${result.error}`);
  return result.output;
}
function binaryAttributeRule(relative) {
  const parts = relative.split("/");
  if (!relative || /[\x00-\x1f\x7f\\]/.test(relative) || relative.includes("\uFFFD") || path5.isAbsolute(relative) || parts.some((part) => !part || part === "." || part === ".." || part.toLowerCase() === ".git")) throw new Error("unsafe LFS merge path");
  const literal = relative.replace(/[\*?\[\]]/g, (value) => `\\${value}`).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `"/${literal}" -merge
`;
}
async function metadata(file) {
  try {
    const info = await lstat2(file, { bigint: true });
    if (info.isSymbolicLink() || !info.isFile() || info.size > BigInt(maxMetadata) || !samePath(await realpath3(file), file)) throw new Error(`unsafe Git metadata: ${file}`);
    const handle = await open4(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    try {
      const before = await handle.stat({ bigint: true });
      if (before.dev !== info.dev || before.ino !== info.ino || before.size !== info.size || before.size > BigInt(maxMetadata)) throw new Error(`Git metadata changed while opening: ${file}`);
      const value = await handle.readFile(), after = await handle.stat({ bigint: true }), current = await lstat2(file, { bigint: true });
      if (value.length > maxMetadata || current.isSymbolicLink() || !current.isFile() || current.dev !== before.dev || current.ino !== before.ino || current.size !== after.size || current.mtimeNs !== after.mtimeNs || current.ctimeNs !== after.ctimeNs || after.size !== before.size || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs) throw new Error(`Git metadata changed while reading: ${file}`);
      return value;
    } finally {
      await handle.close();
    }
  } catch (error) {
    if (error.code === "ENOENT") return void 0;
    throw error;
  }
}
async function safeTempCleanup(root) {
  if (!samePath(path5.dirname(root), tmpdir()) || !path5.basename(root).startsWith("captain-shadow-git-") || !samePath(await realpath3(root), root)) throw new Error("refusing unsafe isolated Git cleanup");
  async function inspect(dir) {
    for (const entry2 of await readdir2(dir, { withFileTypes: true })) {
      const child = path5.join(dir, entry2.name), info = await lstat2(child);
      if (info.isSymbolicLink()) throw new Error("refusing isolated Git cleanup containing a reparse point");
      if (info.isDirectory()) await inspect(child);
    }
  }
  await inspect(root);
  await rm(root, { recursive: true, force: false });
}
function shadowConfig(raw) {
  const entries2 = /* @__PURE__ */ new Map();
  for (const record4 of raw.split("\0")) {
    if (!record4) continue;
    const split = record4.indexOf("\n"), key2 = (split < 0 ? record4 : record4.slice(0, split)).toLowerCase();
    entries2.set(key2, split < 0 ? void 0 : record4.slice(split + 1));
  }
  if (entries2.has("core.excludesfile")) throw new Error("repository core.excludesFile is not supported by isolated Git status");
  const sections = { core: [], status: [], diff: [] };
  let fileMode = true;
  const keys = {
    "core.autocrlf": "autocrlf",
    "core.eol": "eol",
    "core.filemode": "bool",
    "core.symlinks": "bool",
    "core.ignorecase": "bool",
    "core.quotepath": "bool",
    "core.precomposeunicode": "bool",
    "core.trustctime": "bool",
    "core.checkstat": "checkstat",
    "core.ignorestat": "bool",
    "core.safecrlf": "safecrlf",
    "status.renames": "renames",
    "diff.renames": "renames",
    "diff.renamelimit": "limit"
  };
  for (const [key2, kind] of Object.entries(keys)) {
    if (!entries2.has(key2)) continue;
    const original = entries2.get(key2), value = original === void 0 ? "true" : original.toLowerCase();
    let normalized;
    if (["bool", "autocrlf", "renames", "safecrlf"].includes(kind) && ["true", "yes", "on", "1"].includes(value)) normalized = "true";
    else if (["bool", "autocrlf", "renames", "safecrlf"].includes(kind) && ["false", "no", "off", "0", ""].includes(value)) normalized = "false";
    else if (kind === "autocrlf" && value === "input" || kind === "renames" && value === "copies" || kind === "safecrlf" && value === "warn" || kind === "eol" && ["lf", "crlf", "native"].includes(value) || kind === "checkstat" && ["default", "minimal"].includes(value) || kind === "limit" && /^(?:0|[1-9][0-9]{0,6})$/.test(value)) normalized = value;
    else throw new Error(`unsupported Git setting: ${key2}`);
    if (key2 === "core.filemode") fileMode = normalized === "true";
    const [section, name] = key2.split(".");
    sections[section].push(`	${name} = ${normalized}
`);
  }
  if (!entries2.has("core.filemode")) sections.core.push("	filemode = true\n");
  return { config: Object.entries(sections).filter(([, values]) => values.length).map(([section, values]) => `
[${section}]
${values.join("")}`).join(""), fileMode };
}
async function withShadowGit(worktree, git2, operation) {
  const root = path5.resolve(worktree), head = await git2(["rev-parse", "--verify", "HEAD^{commit}"], root);
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(head)) throw new Error("invalid Git HEAD for isolated status");
  const locations = (await git2(["rev-parse", "--path-format=absolute", "--show-object-format", "--git-path", "index", "--git-path", "objects", "--git-path", "info/exclude", "--git-path", "info/attributes", "--shared-index-path"], root)).split(/\r?\n/);
  if (locations.length < 5 || locations.length > 6 || locations.slice(1).some((value) => !path5.isAbsolute(value))) throw new Error("invalid Git metadata paths for isolated status");
  const [objectFormat, indexValue, objectsValue, excludeValue, attributesValue, sharedPathValue] = locations;
  if (objectFormat !== "sha1" && objectFormat !== "sha256") throw new Error("unsupported Git object format");
  const indexPath = path5.resolve(indexValue), objectDir = path5.resolve(objectsValue);
  const objectInfo = await lstat2(objectDir, { bigint: true });
  if (objectInfo.isSymbolicLink() || !objectInfo.isDirectory() || !objectInfo.ino || !samePath(await realpath3(objectDir), objectDir)) throw new Error("Git object store resolves through a reparse point or has no stable identity");
  const assertObjectStore = async () => {
    try {
      const current = await lstat2(objectDir, { bigint: true });
      if (current.isSymbolicLink() || !current.isDirectory() || current.dev !== objectInfo.dev || current.ino !== objectInfo.ino || !samePath(await realpath3(objectDir), objectDir)) throw new Error("identity diverged");
    } catch (error) {
      throw new Error("Git object store changed during isolated operation", { cause: error });
    }
  };
  const originalIndex = await metadata(indexPath);
  if (!originalIndex) throw new Error("Git index is missing; prepare an index before isolated status");
  const sharedPath = sharedPathValue ? path5.resolve(sharedPathValue) : void 0;
  if (sharedPath && !/^sharedindex\.[a-f0-9]{40,64}$/.test(path5.basename(sharedPath))) throw new Error("unsafe Git shared-index path");
  const shared = sharedPath ? await metadata(sharedPath) : void 0;
  if (sharedPath && !shared) throw new Error("Git shared index is missing");
  const excludePath = path5.resolve(excludeValue);
  const exclude = await metadata(excludePath);
  const attributesPath = path5.resolve(attributesValue);
  const infoAttributes = await metadata(attributesPath);
  if ((exclude?.length ?? 0) > 1024 * 1024 || (infoAttributes?.length ?? 0) > 1024 * 1024) throw new Error("Git info metadata exceeds its bounded limit");
  const blockedAttributes = Buffer.concat([infoAttributes ?? Buffer.alloc(0), Buffer.from("\n* -filter -merge\n")]);
  const { config, fileMode } = shadowConfig(await git2(["config", "--null", "--list"], root));
  const temp = await mkdtemp(path5.join(tmpdir(), "captain-shadow-git-")), dir = path5.join(temp, "git");
  const env = safeEnvironment();
  env.GIT_ALTERNATE_OBJECT_DIRECTORIES = JSON.stringify(objectDir.replaceAll("\\", "/"));
  try {
    await invoke2(["init", "--bare", "-q", `--object-format=${objectFormat}`, dir], temp, env);
    if (config) await writeFile2(path5.join(dir, "config"), config, { flag: "a" });
    await writeFile2(path5.join(dir, "HEAD"), `${head}
`);
    await writeFile2(path5.join(dir, "index"), originalIndex);
    if (shared && sharedPath) await writeFile2(path5.join(dir, path5.basename(sharedPath)), shared);
    if (exclude) await writeFile2(path5.join(dir, "info", "exclude"), exclude);
    await writeFile2(path5.join(dir, "info", "attributes"), blockedAttributes);
    const run2 = (args, input) => invoke2([`--git-dir=${dir}`, `--work-tree=${root}`, "-c", `core.hooksPath=${path5.join(temp, "hooks")}`, "-c", "core.fsmonitor=false", "-c", "merge.default=text", ...args], root, env, input);
    await mkdir4(path5.join(temp, "hooks"));
    let expectedIndex = originalIndex;
    const checkAttributes = async (paths, attributes, cached = false) => {
      if (!attributes.length || attributes.some((name) => !/^[a-zA-Z][a-zA-Z0-9._-]*$/.test(name))) throw new Error("invalid Git attribute names");
      const found = [], attrsPath = path5.join(dir, "info", "attributes");
      try {
        await writeFile2(attrsPath, infoAttributes ?? Buffer.alloc(0));
        for (const batch of paths.length ? [paths] : []) {
          const input = Buffer.from(batch.map((value) => `${value}\0`).join(""));
          if (input.length > maxOutput) throw new Error("Git attribute inputs exceed their bounded limit");
          const fields2 = utf8(await run2(["check-attr", ...cached ? ["--cached"] : [], "-z", "--stdin", ...attributes], input)).split("\0");
          if (fields2.at(-1) === "") fields2.pop();
          if (fields2.length !== batch.length * attributes.length * 3) throw new Error("Git attribute result count diverged");
          for (let i = 0; i < batch.length; i++) {
            const values = {};
            for (let j = 0; j < attributes.length; j++) {
              const offset = (i * attributes.length + j) * 3;
              if (fields2[offset] !== batch[i] || fields2[offset + 1] !== attributes[j]) throw new Error("Git attribute result diverged");
              values[attributes[j]] = fields2[offset + 2];
            }
            found.push({ path: batch[i], attributes: values });
          }
        }
      } finally {
        await writeFile2(attrsPath, blockedAttributes);
      }
      return found;
    };
    const writeObject = async (value) => {
      await assertObjectStore();
      const writeEnv = { ...env, GIT_OBJECT_DIRECTORY: objectDir };
      delete writeEnv.GIT_ALTERNATE_OBJECT_DIRECTORIES;
      const actual = (await invoke2([`--git-dir=${dir}`, `--work-tree=${root}`, "hash-object", "-w", "--stdin"], root, writeEnv, value)).toString("ascii").trim();
      const expected = createHash7(objectFormat).update(`blob ${value.length}\0`).update(value).digest("hex");
      await assertObjectStore();
      if (actual !== expected) throw new Error("Git object write diverged");
      return actual;
    };
    const writeMergeCommit = async (tree, ours, theirs) => {
      const oid3 = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
      if (![tree, ours, theirs].every((value2) => oid3.test(value2) && value2.length === head.length) || ours !== head) throw new Error("invalid isolated merge commit binding");
      for (const [value2, type] of [[tree, "tree"], [ours, "commit"], [theirs, "commit"]]) {
        if ((await run2(["cat-file", "-t", value2])).toString("ascii").trim() !== type) throw new Error("isolated merge commit object type diverged");
      }
      const value = Buffer.from(`tree ${tree}
parent ${ours}
parent ${theirs}
author Captain SDLC <captain@invalid> 0 +0000
committer Captain SDLC <captain@invalid> 0 +0000

Private merge preparation
`);
      await assertObjectStore();
      const writeEnv = { ...env, GIT_OBJECT_DIRECTORY: objectDir };
      delete writeEnv.GIT_ALTERNATE_OBJECT_DIRECTORIES;
      const actual = (await invoke2([`--git-dir=${dir}`, `--work-tree=${root}`, "hash-object", "-t", "commit", "-w", "--stdin"], root, writeEnv, value)).toString("ascii").trim();
      const expected = createHash7(objectFormat).update(`commit ${value.length}\0`).update(value).digest("hex");
      await assertObjectStore();
      if (actual !== expected) throw new Error("isolated merge commit object write diverged");
      return actual;
    };
    const stageFiles = async (paths) => {
      const writeEnv = { ...env, GIT_OBJECT_DIRECTORY: objectDir };
      delete writeEnv.GIT_ALTERNATE_OBJECT_DIRECTORIES;
      for (const batch of batches(paths, (value) => value)) {
        await assertObjectStore();
        await utimes(path5.join(dir, "index"), /* @__PURE__ */ new Date(1e3), /* @__PURE__ */ new Date(1e3));
        await invoke2(["--literal-pathspecs", `--git-dir=${dir}`, `--work-tree=${root}`, "-c", `core.hooksPath=${path5.join(temp, "hooks")}`, "-c", "core.fsmonitor=false", "add", "--", ...batch], root, writeEnv);
        await assertObjectStore();
      }
    };
    const publishIndex = async () => {
      await assertObjectStore();
      const lockPath = `${indexPath}.lock`, lock = await open4(lockPath, "wx");
      let closed = false, published = false;
      const ownedLock = await lock.stat({ bigint: true });
      try {
        const current = await metadata(indexPath);
        if (!current || !current.equals(expectedIndex) || await git2(["rev-parse", "--verify", "HEAD^{commit}"], root) !== head) throw new Error("Git HEAD or index changed before index publication");
        await run2(["update-index", "--no-split-index"]);
        const replacement = await metadata(path5.join(dir, "index"));
        if (!replacement) throw new Error("isolated Git index is missing");
        await lock.writeFile(replacement);
        await lock.sync();
        const lockInfo = await lock.stat({ bigint: true }), pathInfo = await lstat2(lockPath, { bigint: true });
        const unchanged = await metadata(indexPath);
        if (pathInfo.isSymbolicLink() || pathInfo.dev !== lockInfo.dev || pathInfo.ino !== lockInfo.ino || !unchanged || !unchanged.equals(expectedIndex) || await git2(["rev-parse", "--verify", "HEAD^{commit}"], root) !== head) throw new Error("Git index authority changed during publication");
        await lock.close();
        closed = true;
        await assertObjectStore();
        await rename2(lockPath, indexPath);
        published = true;
        expectedIndex = replacement;
      } finally {
        if (!closed) await lock.close();
        if (!published) {
          try {
            const found = await lstat2(lockPath, { bigint: true });
            if (!found.isSymbolicLink() && found.dev === ownedLock.dev && found.ino === ownedLock.ino && found.ino !== 0n) await unlink4(lockPath);
          } catch (error) {
            if (error.code !== "ENOENT") throw error;
          }
        }
      }
    };
    let shadow;
    const mergeTree = async (ours, theirs) => {
      assertMergeTreeGitVersion((await run2(["version"])).toString("utf8").trim());
      const oidPattern2 = /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/;
      if (!oidPattern2.test(ours) || !oidPattern2.test(theirs) || ours !== head) throw new Error("invalid isolated merge-tree commit binding");
      if ((await run2(["cat-file", "-t", theirs])).toString("ascii").trim() !== "commit") throw new Error("isolated merge-tree target is not a commit");
      const expectedTree = (await run2(["rev-parse", `${ours}^{tree}`])).toString("ascii").trim();
      const currentTree = (await run2(["write-tree"])).toString("ascii").trim();
      if (currentTree !== expectedTree) throw new Error("isolated merge-tree requires the unchanged source index");
      const originals = entries(await run2(["ls-files", "--stage", "-v", "-z"]));
      if (originals.some((item) => item.flag.toUpperCase() === "S" || /^[a-z]$/.test(item.flag))) throw new Error("isolated merge-tree refuses hidden index entries");
      const bases = (await run2(["merge-base", "--all", ours, theirs])).toString("ascii").trim().split(/\r?\n/).filter(Boolean);
      if (!bases.length || bases.some((value) => !oidPattern2.test(value))) throw new Error("isolated merge-tree requires a valid merge base");
      const snapshots = [], binary = /* @__PURE__ */ new Set();
      for (const revision2 of [.../* @__PURE__ */ new Set([ours, theirs, ...bases])]) {
        await run2(["read-tree", "--no-sparse-checkout", revision2]);
        const indexed = entries(await run2(["ls-files", "--stage", "-v", "-z"]));
        const lfs = await indexedLfs(shadow, false), selected = new Set(lfs.map((item) => item.path));
        for (const item of lfs) binary.add(item.path);
        snapshots.push({ files: new Set(indexed.map((item) => item.path)), lfs: selected });
      }
      for (const name of binary) for (const snapshot of snapshots) if (snapshot.files.has(name) && !snapshot.lfs.has(name)) throw new Error(`LFS attribute transition requires explicit resolution: ${name}`);
      const binaryPaths = [...binary].sort(), folded = /* @__PURE__ */ new Set();
      for (const name of binaryPaths) {
        const key2 = process.platform === "win32" ? name.toLowerCase() : name;
        if (folded.has(key2)) throw new Error("LFS merge has case-colliding paths");
        folded.add(key2);
      }
      await run2(["read-tree", "--no-sparse-checkout", ours]);
      const attrsPath = path5.join(dir, "info", "attributes"), rules = Buffer.concat([infoAttributes ?? Buffer.alloc(0), Buffer.from(`
* -filter
${binaryPaths.map(binaryAttributeRule).join("")}`)]);
      if (rules.length > maxOutput) throw new Error("LFS merge attribute rules exceed the bounded limit");
      try {
        await writeFile2(attrsPath, rules);
        if (binaryPaths.length) {
          const input = Buffer.from(binaryPaths.map((value) => `${value}\0`).join(""));
          const fields2 = utf8(await run2(["check-attr", "--cached", "-z", "--stdin", "filter", "merge"], input)).split("\0");
          if (fields2.at(-1) === "") fields2.pop();
          if (fields2.length !== binaryPaths.length * 6) throw new Error("LFS merge attribute verification diverged");
          for (let i = 0; i < binaryPaths.length; i++) {
            const part = fields2.slice(i * 6, i * 6 + 6);
            if (part[0] !== binaryPaths[i] || part[1] !== "filter" || part[2] !== "unset" || part[3] !== binaryPaths[i] || part[4] !== "merge" || part[5] !== "unset") throw new Error(`LFS merge path does not use the binary driver: ${binaryPaths[i]}`);
          }
        }
        await assertObjectStore();
        const writeEnv = { ...env, GIT_OBJECT_DIRECTORY: objectDir };
        delete writeEnv.GIT_ALTERNATE_OBJECT_DIRECTORIES;
        const result2 = await invokeResult([`--attr-source=${ours}`, `--git-dir=${dir}`, `--work-tree=${root}`, "-c", `core.hooksPath=${path5.join(temp, "hooks")}`, "-c", "core.fsmonitor=false", "-c", "merge.default=text", "merge-tree", "--write-tree", "-z", ours, theirs], root, writeEnv);
        await assertObjectStore();
        if (result2.status !== 0 && result2.status !== 1) throw new Error(`isolated Git merge-tree failed: ${result2.error}`);
        return { status: result2.status === 0 ? "clean" : "conflicts", output: result2.output, binaryPaths };
      } finally {
        await writeFile2(attrsPath, blockedAttributes);
      }
    };
    shadow = { dir, root, indexFile: path5.join(dir, "index"), fileMode, run: run2, mergeTree, checkAttributes, writeObject, writeMergeCommit, stageFiles, publishIndex };
    const result = await operation(shadow);
    await assertObjectStore();
    const finalIndex = await metadata(indexPath), finalShared = sharedPath ? await metadata(sharedPath) : void 0, finalExclude = await metadata(excludePath), finalAttributes = await metadata(attributesPath);
    if (!finalIndex || !finalIndex.equals(expectedIndex) || shared && (!finalShared || !finalShared.equals(shared)) || Boolean(exclude) !== Boolean(finalExclude) || exclude && !exclude.equals(finalExclude) || Boolean(infoAttributes) !== Boolean(finalAttributes) || infoAttributes && !infoAttributes.equals(finalAttributes) || await git2(["rev-parse", "--verify", "HEAD^{commit}"], root) !== head) throw new Error("Git HEAD, index, or info metadata changed during isolated status");
    return result;
  } finally {
    await safeTempCleanup(temp);
  }
}
function entries(data, allowUnmerged = false) {
  const result = [];
  for (const line of utf8(data).split("\0").filter(Boolean)) {
    const match = /^([A-Za-z?]) (\d{6}) ([a-f0-9]{40}(?:[a-f0-9]{24})?) ([0-3])\t([\s\S]+)$/.exec(line);
    if (!match) throw new Error("invalid Git index entry");
    if (match[4] !== "0" && !allowUnmerged) throw new Error("unmerged Git index requires explicit conflict resolution");
    const relative = match[5];
    if (path5.isAbsolute(relative) || relative.split("/").some((part) => !part || part === "." || part === "..")) throw new Error("unsafe Git index path");
    result.push({ path: relative, oid: match[3], mode: match[2], flag: match[1], stage: match[4] });
  }
  return result;
}
function batches(items, render) {
  const result = [];
  let current = [], length = 0;
  for (const item of items) {
    const size = Buffer.byteLength(render(item)) + 4;
    if (size > 7e3) throw new Error("Git path exceeds isolated command limit");
    if (length + size > 7e3) {
      result.push(current);
      current = [];
      length = 0;
    }
    current.push(item);
    length += size;
  }
  if (current.length) result.push(current);
  return result;
}
function parsePointer(pointer, indexOid) {
  const algorithm = indexOid.length === 40 ? "sha1" : "sha256";
  if (createHash7(algorithm).update(`blob ${pointer.length}\0`).update(pointer).digest("hex") !== indexOid) throw new Error("LFS pointer Git object hash mismatch");
  if (pointer.length === 0) return { oid: createHash7("sha256").update(pointer).digest("hex"), size: 0 };
  const value = parseLfsPointer(pointer);
  if (!value || value.size <= 0) throw new Error("LFS index contains an invalid pointer or unsupported extension");
  return value;
}
async function indexedLfs(shadow, allowUnmerged) {
  const all = entries(await shadow.run(["ls-files", "--stage", "-v", "-z"]), allowUnmerged);
  if (all.some((item) => item.stage !== "0" && path5.posix.basename(item.path).toLowerCase() === ".gitattributes")) throw new Error("unmerged Git attributes require explicit conflict resolution");
  const indexed = all.filter((item) => item.stage === "0");
  const selected = [], attributes = await shadow.checkAttributes(indexed.map((item) => item.path), ["filter"], true);
  for (let i = 0; i < indexed.length; i++) {
    const item = indexed[i], value = attributes[i].attributes.filter;
    if (value === "lfs") {
      if (item.mode !== "100644" && item.mode !== "100755") throw new Error("LFS input must be a regular tracked file");
      if (item.flag.toUpperCase() === "S") throw new Error(`sparse LFS path requires an expanded index: ${item.path}`);
      selected.push(item);
    } else if (value !== "unspecified" && value !== "unset") throw new Error(`unsupported Git clean filter for ${item.path}`);
  }
  const oids = [...new Set(selected.map((item) => item.oid))];
  if (!oids.length) return [];
  const sizes = (await shadow.run(["cat-file", "--batch-check"], `${oids.join("\n")}
`)).toString("utf8").trimEnd().split("\n");
  if (sizes.length !== oids.length) throw new Error("LFS object size result count diverged");
  for (let i = 0; i < oids.length; i++) {
    const match = /^([a-f0-9]+) blob ([0-9]+)$/.exec(sizes[i]);
    if (!match || match[1] !== oids[i] || Number(match[2]) >= 1024) throw new Error("LFS index contains a missing, oversized, or non-pointer object");
  }
  const output = await shadow.run(["cat-file", "--batch"], `${oids.join("\n")}
`), pointers = /* @__PURE__ */ new Map();
  let position = 0;
  for (const oid3 of oids) {
    const end = output.indexOf(10, position);
    if (end < 0) throw new Error("truncated LFS object header");
    const match = /^([a-f0-9]+) blob ([0-9]+)$/.exec(output.subarray(position, end).toString("ascii"));
    if (!match || match[1] !== oid3 || Number(match[2]) >= 1024) throw new Error("unexpected LFS object header");
    const size = Number(match[2]), first = end + 1, last = first + size;
    if (last >= output.length || output[last] !== 10) throw new Error("truncated LFS object content");
    pointers.set(oid3, output.subarray(first, last));
    position = last + 1;
  }
  if (position !== output.length) throw new Error("unexpected trailing LFS object data");
  return selected.map((item) => {
    const pointer = pointers.get(item.oid);
    return { path: item.path, indexOid: item.oid, pointer, ...parsePointer(pointer, item.oid) };
  });
}
async function hydrated(root, item) {
  const file = path5.resolve(root, ...item.path.split("/")), relative = path5.relative(root, file);
  if (!relative || relative.startsWith(".." + path5.sep) || path5.isAbsolute(relative)) throw new Error("LFS path escapes its worktree");
  let info;
  try {
    info = await lstat2(file, { bigint: true });
  } catch (error) {
    if (error.code === "ENOENT") return void 0;
    throw error;
  }
  if (info.isSymbolicLink()) throw new Error(`LFS path is a reparse point: ${item.path}`);
  if (!info.isFile()) return void 0;
  if (!samePath(await realpath3(file), file)) throw new Error(`LFS path resolves through a reparse point: ${item.path}`);
  if (info.size !== BigInt(item.size)) {
    if (info.size === BigInt(item.pointer.length) && (await readFile2(file)).equals(item.pointer)) throw new Error(`LFS asset is not hydrated: ${item.path}`);
    return void 0;
  }
  const handle = await open4(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
  try {
    const before = await handle.stat({ bigint: true });
    if (before.dev !== info.dev || before.ino !== info.ino || before.size !== info.size) throw new Error(`LFS input changed while opening: ${item.path}`);
    const hash2 = createHash7("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash2.update(chunk);
    const after = await handle.stat({ bigint: true }), current = await lstat2(file, { bigint: true });
    if (!current.isFile() || current.isSymbolicLink() || after.size !== before.size || after.mode !== before.mode || after.mtimeNs !== before.mtimeNs || after.ctimeNs !== before.ctimeNs || current.ino !== before.ino || current.dev !== before.dev || current.size !== after.size || current.mode !== after.mode || current.mtimeNs !== after.mtimeNs || current.ctimeNs !== after.ctimeNs) throw new Error(`LFS input changed while hashing: ${item.path}`);
    if (hash2.digest("hex") !== item.oid) return void 0;
    return { path: file, dev: after.dev, ino: after.ino, size: after.size, mode: after.mode, mtimeNs: after.mtimeNs, ctimeNs: after.ctimeNs };
  } finally {
    await handle.close();
  }
}
async function safeWorktreeQuery(worktree, git2, command) {
  const result = await withShadowGit(worktree, git2, async (shadow) => {
    const indexed = entries(await shadow.run(["ls-files", "--stage", "-v", "-z"]), true).filter((item) => item.stage === "0");
    const assumed = indexed.filter((item) => item.flag !== item.flag.toUpperCase()).map((item) => item.path);
    const sparse = indexed.filter((item) => item.flag.toUpperCase() === "S").map((item) => item.path);
    for (const batch of batches(assumed, (item) => item)) await shadow.run(["update-index", "--no-assume-unchanged", "--", ...batch]);
    for (const batch of batches(sparse, (item) => item)) await shadow.run(["update-index", "--no-skip-worktree", "--", ...batch]);
    const lfs = await indexedLfs(shadow, true), clean = [], witnesses = [];
    const checked = new Array(lfs.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(8, lfs.length) }, async () => {
      for (; ; ) {
        const index = next++;
        if (index >= lfs.length) return;
        checked[index] = await hydrated(shadow.root, lfs[index]);
      }
    }));
    const indexedModes = new Map(indexed.map((item) => [item.path, item.mode]));
    for (let index = 0; index < lfs.length; index++) {
      const witness = checked[index], mode = indexedModes.get(lfs[index].path);
      if (witness && (!shadow.fileMode || (witness.mode & 0o100n) !== 0n === (mode === "100755"))) {
        clean.push(lfs[index].path);
        witnesses.push(witness);
      }
    }
    for (const batch of batches(clean, (item) => item)) await shadow.run(["update-index", "--assume-unchanged", "--", ...batch]);
    await utimes(shadow.indexFile, /* @__PURE__ */ new Date(1e3), /* @__PURE__ */ new Date(1e3));
    return { output: await shadow.run(command), witnesses };
  });
  for (const witness of result.witnesses) {
    const current = await lstat2(witness.path, { bigint: true });
    if (!current.isFile() || current.isSymbolicLink() || current.dev !== witness.dev || current.ino !== witness.ino || current.size !== witness.size || current.mode !== witness.mode || current.mtimeNs !== witness.mtimeNs || current.ctimeNs !== witness.ctimeNs) throw new Error("LFS input changed during isolated status");
  }
  return result.output;
}
function safeGitDiagnosticStatusRaw(worktree, git2, includeIgnored, ignoreSubmodules) {
  return safeWorktreeQuery(worktree, git2, [
    "status",
    "--porcelain=v1",
    "-z",
    "--no-renames",
    "--untracked-files=all",
    "--ignore-submodules=" + ignoreSubmodules,
    ...includeIgnored ? ["--ignored=matching"] : []
  ]);
}
function safeGitDiffRaw(worktree, git2, base) {
  if (!/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(base)) throw new Error("working-tree diff requires a full commit object ID");
  return safeWorktreeQuery(worktree, git2, ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z", base, "--"]);
}
async function safeGitUnmergedNames(worktree, git2) {
  return withShadowGit(worktree, git2, async (shadow) => (await shadow.run(["diff", "--cached", "--no-ext-diff", "--no-textconv", "--name-only", "--diff-filter=U"])).toString("utf8").trim());
}
var maxOutput, maxMetadata, samePath, safeGitStatus, safeGitDiffNames, safeGitDiffHeadRaw;
var init_git_safe_status = __esm({
  "src/git-safe-status.ts"() {
    "use strict";
    init_lfs();
    maxOutput = 32 * 1024 * 1024;
    maxMetadata = 32 * 1024 * 1024;
    samePath = (a, b) => process.platform === "win32" ? path5.resolve(a).toLowerCase() === path5.resolve(b).toLowerCase() : path5.resolve(a) === path5.resolve(b);
    safeGitStatus = async (worktree, git2) => (await safeWorktreeQuery(worktree, git2, ["status", "--porcelain", "--untracked-files=normal"])).toString("utf8").trim();
    safeGitDiffNames = async (worktree, git2) => (await safeWorktreeQuery(worktree, git2, ["diff", "--no-ext-diff", "--no-textconv", "--name-only"])).toString("utf8").trim();
    safeGitDiffHeadRaw = (worktree, git2) => safeWorktreeQuery(worktree, git2, ["diff", "--no-ext-diff", "--no-textconv", "--name-only", "-z", "HEAD"]);
  }
});

// src/git-lfs-checkout.ts
var init_git_lfs_checkout = __esm({
  "src/git-lfs-checkout.ts"() {
    "use strict";
    init_lfs();
    init_git_safe_status();
  }
});

// src/git-paths.ts
var init_git_paths = __esm({
  "src/git-paths.ts"() {
    "use strict";
  }
});

// src/windows-filesystem.ts
import { execFile as execFile3 } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify as promisify3 } from "node:util";
var exec2, helper, options;
var init_windows_filesystem = __esm({
  "src/windows-filesystem.ts"() {
    "use strict";
    exec2 = promisify3(execFile3);
    helper = fileURLToPath(new URL("../bin/captain-filesystem.exe", import.meta.url));
    options = { windowsHide: true, maxBuffer: 1024 * 1024 };
  }
});

// src/git-lfs-fastforward.ts
var maxIndexBytes;
var init_git_lfs_fastforward = __esm({
  "src/git-lfs-fastforward.ts"() {
    "use strict";
    init_lfs();
    init_git_safe_status();
    init_git_paths();
    init_windows_filesystem();
    init_windows_filesystem();
    maxIndexBytes = 32 * 1024 * 1024;
  }
});

// src/git-lfs-stage.ts
var init_git_lfs_stage = __esm({
  "src/git-lfs-stage.ts"() {
    "use strict";
    init_git_safe_status();
    init_lfs();
  }
});

// src/worktree-storage.ts
var init_worktree_storage = __esm({
  "src/worktree-storage.ts"() {
    "use strict";
    init_authority();
  }
});

// src/task-evidence.ts
function nonEmptyText(value) {
  return typeof value === "string" && value.length > 0 && value === value.trim() && !controls.test(value);
}
function validArtifactPath(path9) {
  return nonEmptyText(path9) && !/[\\:%]/.test(path9) && path9.split("/").every((segment) => segment.length > 0 && segment.toLowerCase() !== ".git" && !/[. ]$/.test(segment));
}
var controls;
var init_task_evidence = __esm({
  "src/task-evidence.ts"() {
    "use strict";
    controls = /[\u0000-\u001f\u007f]/;
  }
});

// src/repository-native-policy.ts
var init_repository_native_policy = __esm({
  "src/repository-native-policy.ts"() {
    "use strict";
    init_task_evidence();
  }
});

// src/workspace.ts
import { AsyncLocalStorage } from "node:async_hooks";
import { execFile as execFile4, spawn as spawn2 } from "node:child_process";
import { copyFile, cp, lstat as lstat3, mkdtemp as mkdtemp2, open as open5, readFile as readFile3, readdir as readdir3, realpath as realpath4, rm as rm2, writeFile as writeFile3 } from "node:fs/promises";
import { tmpdir as tmpdir2 } from "node:os";
import path6 from "node:path";
import { promisify as promisify4 } from "node:util";
function scrubbedEnvironment() {
  const env = { ...process.env };
  for (const name of Object.keys(env)) if (/^(?:GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|QUARANTINE_PATH|SHALLOW_FILE|NAMESPACE|EXEC_PATH|CEILING_DIRECTORIES|DISCOVERY_ACROSS_FILESYSTEM|ATTR_SOURCE|CONFIG|CONFIG_GLOBAL|CONFIG_SYSTEM|CONFIG_NOSYSTEM|CONFIG_COUNT|CONFIG_PARAMETERS|EXTERNAL_DIFF|DIFF_OPTS|(?:LITERAL|GLOB|NOGLOB|ICASE)_PATHSPECS)|GIT_CONFIG_(?:KEY|VALUE)_\d+)$/i.test(name) || name === "PLUGIN_DATA" || name === "CAPTAIN_PLUGIN_DATA") delete env[name];
  return { ...env, GIT_TERMINAL_PROMPT: "0", GIT_PAGER: "cat", GIT_NO_REPLACE_OBJECTS: "1", GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null", GIT_ATTR_NOSYSTEM: "1" };
}
async function gitControls() {
  isolatedGitControlRoot ??= (async () => {
    const root = await mkdtemp2(path6.join(tmpdir2(), "captain-git-controls-"));
    await writeFile3(path6.join(root, "attributes"), "");
    return root;
  })();
  return isolatedGitControlRoot;
}
function withReadOnlyGit(read) {
  return readOnlyGit.run(true, read);
}
async function gitInvocation(args, cwd, temporaryIndex, timeout, retirementAttributeHead) {
  const controls2 = await gitControls(), env = scrubbedEnvironment();
  if (temporaryIndex) env.GIT_INDEX_FILE = temporaryIndex;
  if (timeout) env.GH_PROMPT_DISABLED = "1";
  if (readOnlyGit.getStore()) {
    env.GIT_NO_LAZY_FETCH = "1";
    env.GIT_OPTIONAL_LOCKS = "0";
  }
  if (retirementAttributeHead) {
    env.GIT_ATTR_SOURCE = retirementAttributeHead;
    env.GIT_ALLOW_PROTOCOL = "";
    for (const key2 of Object.keys(env)) if (/^NODE_/i.test(key2)) delete env[key2];
  }
  const command = args[0] === "--no-optional-locks" ? args[1] : args[0];
  const lfsControls = command === "config" ? [] : [
    "-c",
    "filter.lfs.required=false",
    "-c",
    "filter.lfs.process=",
    "-c",
    "filter.lfs.clean=",
    "-c",
    "filter.lfs.smudge=",
    "-c",
    "merge.lfs.driver=false"
  ];
  return exec3("git", [...gitControlArgs(controls2), ...lfsControls, ...args], { cwd, windowsHide: true, env, maxBuffer: maxGitBuffer, timeout });
}
function gitControlArgs(controls2) {
  return [
    "-c",
    `core.hooksPath=${controls2}`,
    "-c",
    `core.attributesFile=${path6.join(controls2, "attributes")}`,
    "-c",
    "merge.default=text",
    "-c",
    "core.fsmonitor=false",
    "-c",
    "pager.diff=false"
  ];
}
async function hasIndexedGitAttributes(cwd) {
  return Boolean((await gitInvocation(["ls-files", "--cached", "-z", "--", ":(icase,glob)**/.gitattributes"], cwd)).stdout);
}
async function git(args, cwd) {
  const command = args[0] === "--no-optional-locks" ? args.slice(1) : args;
  const invocation = command.join("\0");
  const ordinaryStatus = command[0] === "status" && command[1] === "--porcelain" && (command.length === 2 || command.length === 3 && command[2] === "--untracked-files=normal");
  const names = invocation === ["diff", "--no-ext-diff", "--no-textconv", "--name-only"].join("\0");
  const fromHead = invocation === ["diff", "--no-ext-diff", "--no-textconv", "--name-only", "-z", "HEAD"].join("\0");
  const unmerged = invocation === ["diff", "--name-only", "--diff-filter=U"].join("\0") || invocation === ["diff", "--no-ext-diff", "--no-textconv", "--name-only", "--diff-filter=U"].join("\0");
  if (ordinaryStatus) return safeGitStatus(cwd, git);
  if (names) return safeGitDiffNames(cwd, git);
  if (fromHead) return (await safeGitDiffHeadRaw(cwd, git)).toString("utf8");
  if (unmerged) return safeGitUnmergedNames(cwd, git);
  if (args.length === 3 && args[0] === "merge" && args[1] === "--ff-only") {
    const current = await git(["rev-parse", "--verify", "HEAD^{commit}"], cwd);
    const incoming = await git(["rev-parse", "--verify", `${args[2]}^{commit}`], cwd);
    if (await assertSafeGitAttributesAtCommit(cwd, current) || await assertSafeGitAttributesAtCommit(cwd, incoming))
      throw new Error("Git LFS fast-forward requires a safe checkout implementation");
  }
  return (await gitInvocation(args, cwd)).stdout.trim();
}
async function gitRaw(args, cwd) {
  const prefix = ["diff", "--no-ext-diff", "--no-textconv", "--no-renames", "--name-only", "-z"];
  if (args.length === 8 && args.slice(0, 6).join("\0") === prefix.join("\0") && args[7] === "--")
    return (await safeGitDiffRaw(cwd, git, args[6])).toString("utf8");
  return (await gitInvocation(args, cwd)).stdout;
}
async function readOnlyStatusUsesLfs(worktree) {
  if (!await hasIndexedGitAttributes(worktree)) return false;
  const head = await optionalGit(["rev-parse", "--verify", "HEAD^{commit}"], worktree);
  if (!head) return false;
  const attributes = await committedGitAttributes(worktree, head);
  return attributes.some(({ content }) => hasLfsGitAttributes(content)) && attributes.every(({ content }) => !hasExecutableGitAttributes(content, true));
}
function readOnlyWorktreeStatus(worktree, includeIgnored = false, ignoreSubmodules = "dirty") {
  return withReadOnlyGit(async () => {
    const [usesLfs, entries2] = await Promise.all([
      readOnlyStatusUsesLfs(worktree),
      gitRaw(["ls-files", "-v", "--stage", "-z"], worktree)
    ]);
    const uninspected = [...new Set(entries2.split("\0").filter((row) => /^[a-zS] |^\S 160000 /.test(row)).map((row) => row.slice(row.indexOf("	") + 1)))].sort();
    if (usesLfs) {
      const status2 = (await safeGitDiagnosticStatusRaw(worktree, git, includeIgnored, ignoreSubmodules)).toString("utf8");
      return { status: status2, uninspected };
    }
    const config = await gitRaw(["config", "--null", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|process)$"], worktree).catch((error) => {
      if (Number(error.code) === 1) return "";
      throw error;
    });
    const overrides = [...new Set(config.split("\0").filter(Boolean))].flatMap((key2) => ["-c", key2 + "=", "-c", key2.replace(/\.(clean|process)$/, ".required") + "=false"]);
    const status = await gitRaw([
      ...overrides,
      "status",
      "--porcelain=v1",
      "-z",
      "--no-renames",
      "--untracked-files=all",
      "--ignore-submodules=" + ignoreSubmodules,
      ...includeIgnored ? ["--ignored=matching"] : []
    ], worktree);
    return { status, uninspected };
  });
}
async function optionalGit(args, cwd) {
  try {
    return await git(args, cwd);
  } catch {
    return null;
  }
}
async function boundedGitShow(cwd, object4, label3) {
  const value = await git(["show", object4], cwd);
  if (Buffer.byteLength(value) > maxPolicyInput) throw new Error(`${label3} exceeds the bounded input limit`);
  return value;
}
async function committedGitAttributes(cwd, commit) {
  const names = (await gitRaw(["ls-tree", "-r", "-z", "--name-only", commit], cwd)).split("\0").filter((value) => value.toLowerCase() === ".gitattributes" || value.toLowerCase().endsWith("/.gitattributes"));
  const attributes = [];
  for (const file of names) {
    const content = await boundedGitShow(cwd, commit + ":" + file, "Git attributes");
    attributes.push({ file, content });
  }
  return attributes;
}
async function assertSafeGitAttributesAtCommit(cwd, commit) {
  let hasLfs = false;
  for (const { file, content } of await committedGitAttributes(cwd, commit)) {
    if (hasExecutableGitAttributes(content, true)) {
      throw new Error("Git attributes may not configure clean filters or merge drivers: " + file);
    }
    hasLfs ||= hasLfsGitAttributes(content);
  }
  return hasLfs;
}
function hasLfsGitAttributes(content) {
  return content.split(/\r?\n/).some((line) => /(?:^|\s)(?:filter|merge)=lfs(?=\s|$)/.test(line.replace(/\s+#.*$/, "").trim()));
}
function hasExecutableGitAttributes(content, allowLfs = false) {
  return content.split(/\r?\n/).some((line) => {
    let value = line.replace(/\s+#.*$/, "").trim();
    if (allowLfs) value = value.replace(/(^|\s)(?:filter|merge)=lfs(?=\s|$)/g, "$1");
    return Boolean(value && /(?:^|\s)(?:filter|merge)(?:\s|=|$)/i.test(value));
  });
}
var exec3, maxGitBuffer, maxPolicyInput, ignoredNativeGeneratedPaths, approvedGeneratedPaths, isolatedGitControlRoot, readOnlyGit;
var init_workspace = __esm({
  "src/workspace.ts"() {
    "use strict";
    init_release_intent();
    init_lifecycle();
    init_intent_display();
    init_dependency_preparation();
    init_validation();
    init_bookkeeping();
    init_output_retention();
    init_lifecycle_storage();
    init_git_safe_status();
    init_git_lfs_checkout();
    init_git_lfs_fastforward();
    init_git_paths();
    init_git_lfs_stage();
    init_lfs();
    init_worktree_storage();
    init_repository_native_policy();
    exec3 = promisify4(execFile4);
    maxGitBuffer = 10 * 1024 * 1024;
    maxPolicyInput = 1024 * 1024;
    ignoredNativeGeneratedPaths = /* @__PURE__ */ new Set(["saved", "binaries", "intermediate", "deriveddatacache", "scripts/__pycache__", "scripts/tests/__pycache__"]);
    approvedGeneratedPaths = /* @__PURE__ */ new Set([
      ...ignoredNativeGeneratedPaths,
      "library",
      "temp",
      "logs",
      "artifacts",
      "build",
      "builds",
      "obj",
      "bin",
      "dist",
      "coverage",
      "generated",
      ".captain-proof",
      "usersettings",
      ".vs",
      ".idea",
      ".gradle",
      "exportedobj",
      ".consulo",
      "profilercaptures",
      "dirigibles",
      "assets/packages-merged-link",
      "assets/packages-merged-link.meta",
      "assets/_dirigible/temp",
      "assets/_dirigible/temp.meta",
      "assets/streamingassets/dirigiblebuildprovenance.json",
      "assets/streamingassets/dirigiblebuildprovenance.json.meta",
      "assets/addressableassetsdata/link.xml",
      "assets/addressableassetsdata/link.xml.meta",
      "assets/addressableassetsdata/windows/addressables_content_state.bin",
      "assets/addressableassetsdata/windows/addressables_content_state.bin.meta",
      "assets/thirdparty/gameanalytics/resources/gameanalytics/settings.asset",
      "assets/textmesh pro/resources/fonts & materials/liberationsans sdf - fallback.asset",
      "assets/resources/performancetestruninfo.json",
      "assets/resources/performancetestrunsettings.json",
      ".captain-sdlc/unity-relaunch.log",
      "doxygen/dirigibles",
      "doxygen/doxygen_warnings.log",
      "plugins/captain-sdlc/bin",
      "plugins/captain-sdlc/temp/automation-scratch",
      "plugins/captain-sdlc/.captain-proof"
    ]);
    readOnlyGit = new AsyncLocalStorage();
  }
});

// src/user-authorization.ts
var init_user_authorization = __esm({
  "src/user-authorization.ts"() {
    "use strict";
    init_authority();
    init_workspace();
  }
});

// src/intent.ts
var init_intent = __esm({
  "src/intent.ts"() {
    "use strict";
  }
});

// src/user-request.ts
var action, direct, conditionalAction;
var init_user_request = __esm({
  "src/user-request.ts"() {
    "use strict";
    init_intent();
    init_authority();
    init_workspace();
    action = "(?:do|fix|repair|implement|add|build|run|verify|test|review|record|make|create|update|change|refactor|migrate|remove|delete|commit|merge|push|publish|deploy|list|show|capture|start|finish|complete|perform|execute)";
    direct = new RegExp("^(?:(?:please|then|finally|now)\\s+|go ahead and\\s+)?(?:(?:can|could|would) you\\s+(?:please\\s+)?|i (?:want|need) you to\\s+)?" + action + "\\b(?:\\s+|$)", "i");
    conditionalAction = new RegExp("^when (?:the|this|that) .+? (?:is|are) (?:done|complete|finished)\\s*[-,:]\\s*" + action + "\\b", "i");
  }
});

// src/user-request-source.ts
var init_user_request_source = __esm({
  "src/user-request-source.ts"() {
    "use strict";
    init_authority();
    init_workspace();
  }
});

// src/documentation-scope.ts
var maxText;
var init_documentation_scope = __esm({
  "src/documentation-scope.ts"() {
    "use strict";
    init_validation();
    init_workspace();
    maxText = 4 * 1024 * 1024;
  }
});

// src/lifecycle.ts
function proofScopes(run2) {
  return [...run2.profile === "low" ? ["build"] : ["build", "ticket", "feature-smoke", "affected-regression", ...run2.profile === "pre-release" ? ["super-smoke"] : []], ...run2.visualRequired ? ["visual"] : [], ...run2.policy?.commit?.mode === "branch_driven" ? ["release-intent"] : []];
}
var checkpointScopes;
var init_lifecycle = __esm({
  "src/lifecycle.ts"() {
    "use strict";
    init_release_intent();
    init_authority();
    init_begin_diagnostic_adapter();
    init_session_interruption();
    init_validation();
    init_bookkeeping();
    init_user_authorization();
    init_user_request();
    init_user_request_source();
    init_output_retention();
    init_lifecycle_storage();
    init_worktree_storage();
    init_documentation_scope();
    init_run_validation();
    init_intent_display();
    init_dependency_preparation();
    init_run_validation();
    checkpointScopes = ["ticket", "feature-smoke", "affected-regression"];
  }
});

// src/metrics/hosted-actions.ts
var hosted_actions_exports = {};
__export(hosted_actions_exports, {
  analyzeHostedActions: () => analyzeHostedActions,
  hostedActionsAnalysisContext: () => hostedActionsAnalysisContext,
  recommendHostedStop: () => recommendHostedStop
});
import { createHash as createHash13 } from "node:crypto";
import { performance as performance2 } from "node:perf_hooks";
function hash(value) {
  return createHash13("sha256").update(JSON.stringify(value)).digest("hex");
}
function subjectKey(repositoryId, ref2) {
  return [repositoryId, ref2.runId, ref2.attempt, ref2.jobId].join("/");
}
function ref({ run: run2, attempt, job }) {
  return { runId: run2.id, attempt: attempt.number, jobId: job.id };
}
function key(subject) {
  return subjectKey(subject.repository.id, ref(subject));
}
function epoch(value) {
  const time2 = value ? Date.parse(value) : NaN;
  return Number.isFinite(time2) ? time2 : null;
}
function interval(start, end) {
  const left = epoch(start);
  const right = epoch(end);
  return left !== null && right !== null && right >= left ? [left, right] : null;
}
function elapsed(start, end) {
  const span2 = interval(start, end);
  return span2 ? span2[1] - span2[0] : null;
}
function setupTime(job) {
  const execution = interval(job.startedAt, job.completedAt);
  if (!execution || !job.steps?.length) return null;
  const setup = job.steps.filter((step) => /^(?:set up job|checkout\b|set up\b)/i.test(step.name));
  const spans = setup.map((step) => interval(step.startedAt, step.completedAt));
  if (spans.some((span2) => !span2 || span2[0] < execution[0] || span2[1] > execution[1])) return null;
  return intervalLength(union(spans.filter((span2) => span2 !== null)));
}
function reusableWorkflowPins(subject) {
  const pins = subject.attempt.referencedWorkflows ?? (subject.attempt.number === subject.run.runAttempt ? subject.run.referencedWorkflows : void 0);
  if (!pins) return null;
  const unique = new Map(pins.map((pin) => [JSON.stringify([pin.path, pin.sha]), pin]));
  return [...unique].sort(([left], [right]) => left.localeCompare(right)).map(([, pin]) => pin);
}
function matchingPullContext(left, right) {
  const leftPulls = left.run.pullRequests;
  const rightPulls = right.run.pullRequests;
  if (!leftPulls.length || !rightPulls.length) return true;
  return leftPulls.some((a) => rightPulls.some((b) => a.number === b.number && (a.baseRef === null || b.baseRef === null || a.baseRef === b.baseRef) && (a.baseRepositoryId === null || b.baseRepositoryId === null || a.baseRepositoryId === b.baseRepositoryId)));
}
function link4(subject) {
  const root = `https://github.com/${subject.repository.fullName}/actions/runs/${subject.run.id}`;
  return {
    repositoryId: subject.repository.id,
    ...ref(subject),
    workflowId: subject.run.workflowId,
    workflowPath: subject.run.path,
    workflowDefinitions: subject.run.workflowDefinitions ?? [],
    referencedWorkflows: reusableWorkflowPins(subject),
    runArtifacts: subject.run.artifacts ?? null,
    event: subject.run.event,
    pullRequests: subject.run.pullRequests,
    headSha: subject.run.headSha,
    jobHeadSha: subject.job.headSha,
    runnerLabels: subject.job.labels,
    runnerId: subject.job.runnerId,
    runnerGroupId: subject.job.runnerGroupId,
    checkRunId: subject.job.checkRunId,
    observationSource: subject.source,
    runUrl: `${root}/attempts/${subject.attempt.number}`,
    jobUrl: `${root}/job/${subject.job.id}`,
    conclusion: subject.job.conclusion,
    queueMs: subject.queueMs,
    executionMs: subject.executionMs,
    setupMs: subject.setupMs,
    proof: subject.proof ?? null
  };
}
function measurement(subject) {
  const { job, run: run2, attempt, repository: repository2, executionMs } = subject;
  const revision2 = attempt.headSha ?? run2.headSha;
  const startedAt = epoch(job.startedAt);
  const outcome = job.conclusion === "success" ? "passed" : job.conclusion === "failure" ? "failed" : job.conclusion === "cancelled" ? "cancelled" : job.conclusion === "skipped" ? "skipped" : job.status === "completed" ? "unknown" : "open";
  const id6 = `github-actions:${key(subject)}`;
  return {
    schemaVersion: 1,
    kind: "span",
    id: id6,
    activity: "verification",
    reason: "github-actions-job",
    outcome,
    tool: "github-actions",
    timingRole: "activity",
    sourceRunId: String(run2.id),
    sourceStageId: String(run2.workflowId),
    retry: attempt.number > 1,
    reference: {
      schemaVersion: 1,
      repository: repository2.fullName,
      runId: String(run2.id),
      attemptId: String(attempt.number),
      revision: revision2
    },
    producer: { name: "github-actions", version: "1" },
    confidence: executionMs === null ? "unavailable" : "exact",
    timestamp: startedAt === null ? void 0 : new Date(startedAt).toISOString(),
    end: executionMs === null || outcome === "open" ? void 0 : job.completedAt ?? void 0,
    elapsedMs: executionMs === null || outcome === "open" ? void 0 : executionMs,
    // Provenance travels with the hosted evidence. The portable timing stays
    // identical when the same provider record is read again through a cache.
    evidence: { id: id6, sha256: hash({ runId: run2.id, attempt: attempt.number, job }) }
  };
}
function sameWorkflow(subject) {
  return [
    subject.repository.id,
    subject.run.workflowId,
    subject.run.path,
    subject.run.headRepositoryId,
    subject.job.runnerGroupId,
    [...subject.job.labels].sort()
  ];
}
function applicable(subject) {
  const { proof, run: run2, attempt, job } = subject;
  if (!proof || !attempt.complete || !job.labels.length || epoch(job.startedAt) === null) return null;
  if (job.headSha && job.headSha !== run2.headSha && job.headSha !== proof.testedSha) return null;
  if (attempt.headSha && attempt.headSha !== run2.headSha) return null;
  const primaryPin = run2.path?.match(/@([a-f0-9]{40}|[a-f0-9]{64})$/)?.[1];
  if (primaryPin && primaryPin !== proof.workflowSha) return null;
  const reportedBases = run2.pullRequests.flatMap((pull) => pull.baseSha ?? []);
  if (reportedBases.length && (!proof.baseSha || !reportedBases.includes(proof.baseSha))) return null;
  return JSON.stringify([
    sameWorkflow(subject),
    run2.headSha,
    proof.purpose,
    proof.jobKey,
    proof.lineage,
    proof.baseSha,
    proof.testedSha,
    proof.workflowSha,
    proof.configuration,
    proof.dependencies,
    proof.artifacts,
    proof.runnerProfile,
    proof.checkName,
    proof.checkAppId,
    reusableWorkflowPins(subject)
  ]);
}
function compareTime(left, right) {
  return (epoch(left.job.completedAt) ?? Infinity) - (epoch(right.job.completedAt) ?? Infinity) || left.run.id - right.run.id || left.attempt.number - right.attempt.number || left.job.id - right.job.id;
}
function group2(subjects, identity) {
  const groups = /* @__PURE__ */ new Map();
  for (const subject of subjects) {
    const id6 = identity(subject);
    if (id6 === null) continue;
    const members = groups.get(id6) ?? [];
    members.push(subject);
    groups.set(id6, members);
  }
  return groups.values();
}
function classification(left, right) {
  if (left.run.id === right.run.id && left.attempt.number !== right.attempt.number) return "unchanged-rerun";
  return left.run.event !== right.run.event ? "overlapping-trigger" : "overlapping-stage";
}
function finding(category, disposition, subject, reason, comparison, recoverableRunnerMs = null) {
  const sources = comparison ? [subject, comparison] : [subject];
  const brief = {
    "overlapping-trigger": "Review trigger overlap against the exact required-check identity.",
    "overlapping-stage": "Review whether the retained stage already supplies the same applicable proof.",
    "unchanged-rerun": "Review whether existing proof or a narrower permitted retry covers this input.",
    "superseded-head": "Review the stale-work window and reconcile only jobs explicitly allowed to stop.",
    "failed-verification": "Keep the failed evidence and identify its regression, infrastructure, or input cause.",
    "required-verification": "Retain the independent, release, or required check at its exact input."
  }[category];
  const safeguards2 = [
    "Retain required check identities, protected branch checks and independent proof.",
    "Validate the exact base, tested revision, workflow, configuration, runner, dependencies and artifacts.",
    "Require a separately authorized CAP-PERF-RECON task before any remediation."
  ];
  const findingsRoot = category === "overlapping-trigger" ? "trigger-overlap" : category;
  return {
    id: `hosted-${hash([category, key(subject), disposition === "incomplete" ? comparison && key(comparison) : null]).slice(0, 28)}`,
    classification: category,
    disposition,
    repository: subject.repository.fullName,
    feature: "CAP-PERF-DISC",
    targetTask: "CAP-PERF-RECON",
    taskRefs: [...new Set(sources.flatMap((row) => row.proof?.taskId ?? []))],
    evidence: sources.map(link4),
    reason,
    confidence: disposition === "incomplete" ? "unverified" : "evidence-backed",
    rootCause: findingsRoot,
    historicalRunnerMs: subject.executionMs,
    recoverableRunnerMs,
    criticalPathImpactMs: null,
    frequency: 1,
    billingIsKnown: false,
    uncertainty: "Execution is observed where timestamps exist. Quota and billing are unavailable.",
    remedy: brief,
    safeguards: safeguards2,
    validation: {
      before: sources.map((row) => ({
        ...ref(row),
        headSha: row.run.headSha,
        testedSha: row.proof?.testedSha ?? null,
        checkName: row.proof?.checkName ?? null,
        checkAppId: row.proof?.checkAppId ?? null
      })),
      after: "Replay matched inputs on existing fixtures, retain the same check obligations, and compare runner time only on separately authorized equivalent proof."
    }
  };
}
function supersededTime(row, successor) {
  if (!row.proof || !successor.proof || row.proof.requirement !== "optional" || !applicable(row) || !applicable(successor) || successor.job.conclusion !== "success" || row.run.headSha === successor.run.headSha || row.run.headBranch !== successor.run.headBranch || row.run.event !== successor.run.event || row.proof.lineage !== successor.proof.lineage || row.proof.purpose !== successor.proof.purpose || row.proof.jobKey !== successor.proof.jobKey || row.proof.checkName !== successor.proof.checkName || row.proof.checkAppId !== successor.proof.checkAppId || row.proof.runnerProfile !== successor.proof.runnerProfile || !matchingPullContext(row, successor) || JSON.stringify(sameWorkflow(row)) !== JSON.stringify(sameWorkflow(successor))) return null;
  if (row.job.conclusion !== "success" && row.job.conclusion !== "cancelled") return null;
  const oldCreated = epoch(row.run.createdAt);
  const newCreated = epoch(successor.run.createdAt);
  const execution = interval(row.job.startedAt, row.job.completedAt);
  if (!execution || oldCreated === null || newCreated === null || newCreated <= oldCreated) return null;
  return Math.max(0, execution[1] - Math.max(execution[0], newCreated));
}
function recommendHostedStop(input) {
  const { samplesMs, successFloorMs, minimumImprovementMs, budgetMs, spentMs, mandatoryProof, signedHandoff } = optimizationSchema.parse(input);
  const last = samplesMs.slice(-3);
  const reason = samplesMs.some((sample) => sample <= successFloorMs) ? "success-floor" : spentMs >= budgetMs ? "budget" : last.length === 3 && last[0] - Math.min(...last) < minimumImprovementMs ? "plateau" : null;
  return { reason, disposition: reason ? "stop-discretionary" : "retain-and-reassess", mandatoryProof, signedHandoff };
}
function analyzeFindings(rows, subjects) {
  const findings = [];
  const attributed = /* @__PURE__ */ new Set();
  for (const row of rows) {
    const successor = row.proof?.supersededBy && subjects.get(subjectKey(row.repository.id, row.proof.supersededBy));
    const recoverable = successor ? supersededTime(row, successor) : null;
    if (successor && recoverable && recoverable > 0) {
      attributed.add(key(row));
      findings.push(finding(
        "superseded-head",
        "candidate",
        row,
        "The recorded lineage superseded this optional job while it was still executing.",
        successor,
        recoverable
      ));
    }
    if (row.job.conclusion === "failure") {
      findings.push(finding("failed-verification", "retained", row, "The cause and rerun eligibility require diagnosis."));
    } else if (row.proof && row.proof.requirement !== "optional") {
      findings.push(finding("required-verification", "retained", row, "The supplied proof context reserves this check."));
    }
  }
  for (const matching of group2(rows.filter((row) => row.job.conclusion === "success"), applicable)) {
    if (matching.length < 2) continue;
    matching.sort((left, right) => Number(left.proof?.requirement === "optional") - Number(right.proof?.requirement === "optional") || compareTime(left, right));
    const retained = matching.find((row) => !attributed.has(key(row)));
    if (!retained) continue;
    for (const row of matching) {
      if (row === retained || row.proof?.requirement !== "optional" || attributed.has(key(row)) || !matchingPullContext(row, retained) || row.executionMs === null || row.executionMs <= 0) continue;
      attributed.add(key(row));
      findings.push(finding(
        classification(row, retained),
        "candidate",
        row,
        "The same recorded exact inputs have successful retained proof and this job is explicitly optional.",
        retained,
        row.executionMs
      ));
    }
  }
  const coarseKey = (row) => JSON.stringify([sameWorkflow(row), row.run.headSha, row.job.name]);
  for (const matching of group2(rows, coarseKey)) {
    if (matching.length < 2) continue;
    matching.sort(compareTime);
    const [first, ...rest] = matching;
    for (const row of rest) {
      if (attributed.has(key(row)) || applicable(row) && applicable(first)) continue;
      const category = classification(row, first);
      findings.push(finding(
        category,
        "incomplete",
        row,
        "Provider identity suggests overlap. Resolve exact test inputs, job purpose, required checks and any failed-job diagnosis.",
        first
      ));
    }
  }
  return findings.sort((left, right) => (right.recoverableRunnerMs ?? -1) - (left.recoverableRunnerMs ?? -1) || (left.disposition === "incomplete" ? 0 : 1) - (right.disposition === "incomplete" ? 0 : 1) || left.id.localeCompare(right.id));
}
function sumKnown(values) {
  const known = values.filter((value) => value !== null);
  return known.length ? known.reduce((sum, value) => sum + value, 0) : null;
}
function analyzeHostedActions(snapshot, input = {}) {
  const started = performance2.now();
  const context = hostedActionsAnalysisContext.parse(input);
  const proofs = /* @__PURE__ */ new Map();
  const proofConflicts = /* @__PURE__ */ new Set();
  for (const proof of context.proofs) {
    const id6 = subjectKey(proof.repositoryId, proof);
    const prior = proofs.get(id6);
    if (prior && hash(prior) !== hash(proof)) proofConflicts.add(id6);
    proofs.set(id6, proof);
  }
  const subjects = /* @__PURE__ */ new Map();
  const conflicts = /* @__PURE__ */ new Set();
  let duplicates = 0;
  for (const entry2 of snapshot.repositories) {
    for (const run2 of entry2.runs) for (const attempt of run2.attempts) for (const job of attempt.jobs) {
      const row = {
        repository: entry2.repository,
        run: run2,
        attempt,
        job,
        executionMs: elapsed(job.startedAt, job.completedAt),
        queueMs: elapsed(job.createdAt, job.startedAt),
        setupMs: setupTime(job),
        source: attempt.source === "cache" ? "cache" : snapshot.source
      };
      const id6 = key(row);
      const prior = subjects.get(id6);
      if (!prior) subjects.set(id6, row);
      else if (hash({ ...link4(prior), observationSource: row.source }) === hash(link4(row)) && hash(prior.job.steps) === hash(row.job.steps)) {
        duplicates++;
        if (row.source === "github") subjects.set(id6, row);
      } else conflicts.add(id6);
    }
  }
  for (const id6 of conflicts) subjects.delete(id6);
  const rows = [...subjects.values()].sort((a, b) => key(a).localeCompare(key(b)));
  const source2 = snapshot.source === "github" && (context.proofs.length || rows.some((row) => row.source === "cache")) ? "operator" : snapshot.source;
  for (const row of rows) {
    const id6 = key(row);
    if (!proofConflicts.has(id6)) row.proof = proofs.get(id6);
  }
  const analysisDiagnostics = {
    duplicateJobs: duplicates,
    conflictingJobs: conflicts.size,
    conflictingProofs: proofConflicts.size,
    invalidObservations: 0,
    unresolvedProofs: [...proofs.keys()].filter((id6) => !subjects.has(id6)).length
  };
  const normalized = normalizeObservations(rows.map(measurement), () => analysisDiagnostics.invalidObservations++);
  const ranked = analyzeFindings(rows, subjects);
  const findings = ranked.slice(0, 200);
  const groups = /* @__PURE__ */ new Map();
  for (const finding2 of findings.filter((row) => row.disposition === "candidate")) {
    const root = groups.get(finding2.rootCause) ?? { frequency: 0, repositories: /* @__PURE__ */ new Set() };
    root.frequency++;
    root.repositories.add(finding2.repository);
    groups.set(finding2.rootCause, root);
  }
  const windows = rows.flatMap((row) => {
    const span2 = interval(row.job.startedAt, row.job.completedAt);
    return span2 ? [span2] : [];
  });
  const executionMs = sumKnown(rows.map((row) => row.executionMs));
  return {
    schemaVersion: 1,
    source: source2,
    observedAt: snapshot.observedAt,
    window: snapshot.window,
    billing: { observedMinutes: null, quotaPercent: null, source: "unavailable" },
    executionMs,
    queueMs: sumKnown(rows.map((row) => row.queueMs)),
    setupMs: sumKnown(rows.map((row) => row.setupMs)),
    cancelledExecutionMs: sumKnown(rows.filter((row) => row.job.conclusion === "cancelled").map((row) => row.executionMs)),
    overlappingExecutionMs: executionMs === null ? null : executionMs - intervalLength(union(windows)),
    recoverableRunnerMs: sumKnown(ranked.map((row) => row.recoverableRunnerMs)),
    coverage: snapshot.repositories.map(({ repository: repository2, coverage, runs }) => ({
      repository: repository2,
      ...coverage,
      runs: runs.length,
      attempts: runs.reduce((total, run2) => total + run2.attempts.length, 0)
    })),
    unknownTiming: {
      execution: rows.filter((row) => row.executionMs === null).length,
      queue: rows.filter((row) => row.queueMs === null).length,
      setup: rows.filter((row) => row.setupMs === null).length
    },
    observations: normalized.observations,
    analysisDiagnostics,
    findings,
    omittedFindings: ranked.length - findings.length,
    findingGroups: [...groups].map(([rootCause, value]) => ({ rootCause, frequency: value.frequency, repositories: [...value.repositories].sort() })),
    optimization: context.optimization ? recommendHostedStop(context.optimization) : null,
    provenance: {
      providerJobs: rows.filter((row) => row.source === "github").length,
      cachedJobs: rows.filter((row) => row.source === "cache").length,
      replayedJobs: rows.filter((row) => row.source === "operator" || row.source === "fixture").length
    },
    overhead: { ...snapshot.overhead, analysisMs: performance2.now() - started }
  };
}
var naturalId, oid, digest6, text, stableRef, jobReference, proofSchema, milliseconds, optimizationSchema, hostedActionsAnalysisContext;
var init_hosted_actions = __esm({
  "src/metrics/hosted-actions.ts"() {
    "use strict";
    init_zod();
    init_aggregate();
    init_intervals();
    naturalId = external_exports.number().int().positive().max(Number.MAX_SAFE_INTEGER);
    oid = external_exports.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
    digest6 = external_exports.string().regex(/^[a-f0-9]{64}$/);
    text = external_exports.string().trim().min(1).max(180).regex(/^[^\x00-\x1f\x7f]+$/);
    stableRef = external_exports.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+#-]{0,179}$/);
    jobReference = external_exports.object({ runId: naturalId, attempt: naturalId, jobId: naturalId }).strict();
    proofSchema = jobReference.extend({
      repositoryId: naturalId,
      taskId: stableRef.optional(),
      purpose: text,
      jobKey: text,
      lineage: text,
      baseSha: oid.nullable(),
      testedSha: oid,
      workflowSha: oid,
      configuration: digest6,
      dependencies: external_exports.union([digest6, external_exports.literal("none")]),
      artifacts: external_exports.union([digest6, external_exports.literal("none")]),
      runnerProfile: text,
      checkName: text,
      checkAppId: naturalId,
      requirement: external_exports.enum(["optional", "required", "independent", "release"]),
      evidenceReference: text,
      supersededBy: jobReference.optional()
    }).strict();
    milliseconds = external_exports.number().nonnegative().finite().max(Number.MAX_SAFE_INTEGER);
    optimizationSchema = external_exports.object({
      successFloorMs: milliseconds,
      minimumImprovementMs: milliseconds.positive(),
      budgetMs: milliseconds,
      spentMs: milliseconds,
      samplesMs: external_exports.array(milliseconds).max(50),
      mandatoryProof: external_exports.array(text).max(32),
      signedHandoff: text.nullable()
    }).strict();
    hostedActionsAnalysisContext = external_exports.object({
      proofs: external_exports.array(proofSchema).max(512).default([]),
      optimization: optimizationSchema.optional()
    }).strict();
  }
});

// src/draft-publication.ts
function draftPublicationCorrelation(body) {
  const markers = [...body.matchAll(/^<!-- captain-publication:([a-f0-9]{64}) -->[ \t]*\r?$/gm)];
  return markers.length === 1 ? markers[0][1] : null;
}
var init_draft_publication = __esm({
  "src/draft-publication.ts"() {
    "use strict";
    init_authority();
  }
});

// src/github-native-project.ts
function membershipQuery(ownerType) {
  return `query CaptainProjectMembership($owner: String!, $projectNumber: Int!, $issueId: ID!, $after: String, $first: Int!) {
    projectOwner: ${ownerType === "organization" ? "organization" : "user"}(login: $owner) {
      __typename login projectV2(number: $projectNumber) { id number public }
    }
    issue: node(id: $issueId) {
      ${issueIdentity}
      ... on Issue {
        projectItems(first: $first, after: $after, includeArchived: true) {
          totalCount nodes { id isArchived project { id } } pageInfo { hasNextPage endCursor }
        }
      }
    }
  }`;
}
function record2(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function isId2(value) {
  return typeof value === "string" && idPattern.test(value);
}
function requireMatch(condition, reason) {
  if (!condition) throw new ProjectReadStop("blocked", reason);
}
function partialListing() {
  throw new ProjectReadStop("pending", "partial-listing");
}
function inaccessible() {
  throw new ProjectReadStop("pending", "access-unavailable");
}
function validate(input, project) {
  requireMatch((project.ownerType === "organization" || project.ownerType === "user") && typeof project.ownerLogin === "string" && ownerPattern.test(project.ownerLogin) && Number.isSafeInteger(project.number) && project.number > 0 && project.number <= 2147483647 && isId2(project.nodeId) && (project.visibility === "private" || project.visibility === "public"), "invalid-project-selection");
  requireMatch(Number.isSafeInteger(input.repository.id) && input.repository.id > 0 && typeof input.repository.fullName === "string" && repoPattern.test(input.repository.fullName) && !/\/(?:\.|\.\.)$/.test(input.repository.fullName) && (input.repositoryVisibility === "private" || input.repositoryVisibility === "public") && input.issue.repositoryId === input.repository.id && Number.isSafeInteger(input.issue.number) && input.issue.number > 0 && isId2(input.issue.nodeId), "invalid-issue-selection");
  const field = project.statusField;
  if (field) requireMatch(isId2(field.nodeId) && typeof field.name === "string" && field.name.trim().length > 0 && field.name.length <= 128 && !/[\x00-\x1f\x7f]/.test(field.name) && Array.isArray(field.allowedOptionIds) && field.allowedOptionIds.length <= 100 && field.allowedOptionIds.every(isId2), "invalid-status-field-selection");
}
async function graphql(invoke3, query, variables) {
  let response;
  try {
    response = await invoke3(["api", "graphql", "--hostname", "github.com", "--method", "POST", "--input", "-"], JSON.stringify({ query, variables }));
  } catch {
    throw new ProjectReadStop("pending", "provider-unavailable");
  }
  if (Buffer.byteLength(response.stdout) > maxGraphqlBytes) throw new ProjectReadStop("pending", "partial-response");
  let envelope;
  try {
    envelope = record2(JSON.parse(response.stdout));
  } catch {
    throw new ProjectReadStop("pending", response.exitCode === 0 ? "partial-response" : "provider-unavailable");
  }
  if (typeof envelope?.message === "string" && /^API rate limit exceeded\b/i.test(envelope.message)) {
    throw new ProjectReadStop("pending", "rate-limited");
  }
  if (envelope?.errors !== void 0) {
    if (!Array.isArray(envelope.errors)) throw new ProjectReadStop("pending", "partial-response");
    const codes = envelope.errors.map((value) => {
      const error = record2(value);
      const extensions = record2(error?.extensions);
      return error?.type ?? extensions?.type ?? extensions?.code;
    });
    if (codes.includes("RATE_LIMITED")) throw new ProjectReadStop("pending", "rate-limited");
    if (codes.some((code) => typeof code === "string" && accessErrors.has(code))) inaccessible();
    if (envelope.errors.length > 0) throw new ProjectReadStop("pending", "partial-response");
  }
  if (response.exitCode !== 0) throw new ProjectReadStop("pending", "provider-unavailable");
  const data = record2(envelope?.data);
  if (!data) throw new ProjectReadStop("pending", "partial-response");
  return data;
}
function verifyProject(value, selection) {
  const project = record2(value);
  if (!project) inaccessible();
  requireMatch(project.id === selection.nodeId && project.number === selection.number, "project-mismatch");
  requireMatch(project.public === (selection.visibility === "public"), "project-visibility-mismatch");
  return project;
}
function verifyIssue(value, input) {
  const issue = record2(value);
  if (!issue) inaccessible();
  requireMatch(issue.__typename === "Issue" && issue.id === input.issue.nodeId && issue.number === input.issue.number, "issue-mismatch");
  const repository2 = record2(issue.repository);
  requireMatch(repository2?.databaseId === input.repository.id && repository2.nameWithOwner === input.repository.fullName, "repository-mismatch");
  requireMatch(repository2.visibility === input.repositoryVisibility.toUpperCase(), "repository-visibility-mismatch");
  return issue;
}
async function readMembership(invoke3, input, selection) {
  const query = membershipQuery(selection.ownerType);
  const cursors = /* @__PURE__ */ new Set();
  const itemIds = /* @__PURE__ */ new Set();
  let total;
  let after = null;
  let selected;
  for (let page = 0; page < maxPages; page++) {
    const data = await graphql(invoke3, query, {
      owner: selection.ownerLogin,
      projectNumber: selection.number,
      issueId: input.issue.nodeId,
      after,
      first: pageSize
    });
    const owner = record2(data.projectOwner);
    if (!owner) inaccessible();
    requireMatch(owner.__typename === (selection.ownerType === "organization" ? "Organization" : "User") && owner.login === selection.ownerLogin, "project-owner-mismatch");
    verifyProject(owner.projectV2, selection);
    const issue = verifyIssue(data.issue, input);
    const connection = record2(issue.projectItems);
    const pageInfo = record2(connection?.pageInfo);
    const count5 = connection?.totalCount;
    const nodes = connection?.nodes;
    if (!Array.isArray(nodes) || nodes.length > pageSize || !pageInfo || typeof pageInfo.hasNextPage !== "boolean" || typeof count5 !== "number" || !Number.isSafeInteger(count5) || count5 < 0 || count5 > maxPages * pageSize || total !== void 0 && count5 !== total) partialListing();
    total = count5;
    for (const node of nodes) {
      const item = record2(node);
      const projectId = record2(item?.project)?.id;
      if (!item || !isId2(item.id) || !isId2(projectId) || typeof item.isArchived !== "boolean" || itemIds.has(item.id)) partialListing();
      itemIds.add(item.id);
      if (projectId === selection.nodeId) {
        requireMatch(!selected, "ambiguous-membership");
        selected = { itemNodeId: item.id, archived: item.isArchived };
      }
    }
    if (!pageInfo.hasNextPage) {
      if (itemIds.size !== count5) partialListing();
      return selected;
    }
    const cursor = pageInfo.endCursor;
    if (itemIds.size >= count5 || nodes.length === 0 || typeof cursor !== "string" || cursor.length === 0 || cursor.length > 2048 || cursors.has(cursor)) partialListing();
    cursors.add(cursor);
    after = cursor;
  }
  return partialListing();
}
function sameField(value, policy) {
  const field = record2(value);
  return field?.__typename === "ProjectV2SingleSelectField" && field.id === policy.nodeId && field.name === policy.name;
}
async function readStatus(invoke3, input, selection, item, policy) {
  let data;
  try {
    data = await graphql(invoke3, statusQuery, { itemId: item.itemNodeId, fieldName: policy.name });
  } catch (error) {
    if (error instanceof ProjectReadStop && error.state === "pending") return { state: "unavailable", reason: error.reason };
    throw error;
  }
  const observed = record2(data.item);
  if (!observed) inaccessible();
  requireMatch(
    observed.__typename === "ProjectV2Item" && observed.id === item.itemNodeId && observed.isArchived === item.archived,
    "membership-drift"
  );
  verifyIssue(observed.content, input);
  const project = verifyProject(observed.project, selection);
  if (!sameField(project.policyField, policy)) return { state: "unavailable", reason: "field-mismatch" };
  if (observed.status === null) return { state: "unset", fieldNodeId: policy.nodeId };
  const status = record2(observed.status);
  if (status?.__typename !== "ProjectV2ItemFieldSingleSelectValue" || !sameField(status.field, policy)) {
    return { state: "unavailable", reason: "field-mismatch" };
  }
  if (typeof status.optionId !== "string" || !policy.allowedOptionIds.includes(status.optionId)) {
    return { state: "unavailable", reason: "option-not-allowed" };
  }
  return { state: "observed", fieldNodeId: policy.nodeId, optionId: status.optionId };
}
function createGitHubNativeProjectReader(invoke3) {
  return async (input) => {
    const project = input?.project;
    if (!input || !project) return { state: "disabled" };
    try {
      validate(input, project);
      const selected = { projectNodeId: project.nodeId, projectVisibility: project.visibility };
      const item = await readMembership(invoke3, input, project);
      if (!item) return { state: "not-linked", ...selected };
      const status = project.statusField ? await readStatus(invoke3, input, project, item, project.statusField) : { state: "not-configured" };
      return { state: "linked", ...selected, ...item, status };
    } catch (error) {
      if (error instanceof ProjectReadStop) return { state: error.state, reason: error.reason };
      throw error;
    }
  };
}
var ownerPattern, repoPattern, idPattern, pageSize, maxPages, maxGraphqlBytes, accessErrors, issueIdentity, statusQuery, ProjectReadStop;
var init_github_native_project = __esm({
  "src/github-native-project.ts"() {
    "use strict";
    ownerPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
    repoPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
    idPattern = /^[A-Za-z0-9+/_=-]{1,256}$/;
    pageSize = 50;
    maxPages = 8;
    maxGraphqlBytes = 1024 * 1024;
    accessErrors = /* @__PURE__ */ new Set(["FORBIDDEN", "UNAUTHORIZED", "INSUFFICIENT_SCOPES", "NOT_FOUND"]);
    issueIdentity = `__typename ... on Issue { id number repository { databaseId nameWithOwner visibility } }`;
    statusQuery = `query CaptainProjectStatus($itemId: ID!, $fieldName: String!) {
  item: node(id: $itemId) {
    __typename
    ... on ProjectV2Item {
      id isArchived
      content { ${issueIdentity} }
      project {
        id number public
        policyField: field(name: $fieldName) {
          __typename ... on ProjectV2SingleSelectField { id name }
        }
      }
      status: fieldValueByName(name: $fieldName) {
        __typename
        ... on ProjectV2ItemFieldSingleSelectValue {
          optionId field { __typename ... on ProjectV2SingleSelectField { id name } }
        }
      }
    }
  }
}`;
    ProjectReadStop = class extends Error {
      constructor(state, reason) {
        super(reason);
        this.state = state;
        this.reason = reason;
      }
    };
  }
});

// src/project-membership-github.ts
function permissionQuery(ownerType) {
  return `query CaptainProjectMembershipPermission($owner: String!, $projectNumber: Int!) {
    viewer { databaseId }
    projectOwner: ${ownerType === "organization" ? "organization" : "user"}(login: $owner) {
      __typename login projectV2(number: $projectNumber) { id number public closed viewerCanUpdate }
    }
  }`;
}
function record3(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function validId(value) {
  return typeof value === "string" && nodeId.test(value);
}
function numberId(value) {
  return Number.isSafeInteger(value) && value > 0;
}
function requireBinding(condition, message, status) {
  if (!condition) throw new GitHubProjectMembershipError("refused", message, status);
}
function exactBinding({ scope, actorId }) {
  const { repository: repository2, repositoryVisibility, issue, project, taskId, targetRef } = scope;
  requireBinding(numberId(actorId), "Invalid authenticated actor for Project membership.");
  requireBinding(numberId(repository2.id) && typeof repository2.fullName === "string" && repoName.test(repository2.fullName) && !/\/(?:\.|\.\.)$/.test(repository2.fullName) && (repositoryVisibility === "private" || repositoryVisibility === "public") && issue.repositoryId === repository2.id && numberId(issue.number) && validId(issue.nodeId), "Invalid exact GitHub repository or issue.");
  requireBinding((project.ownerType === "organization" || project.ownerType === "user") && typeof project.ownerLogin === "string" && ownerName.test(project.ownerLogin) && numberId(project.number) && project.number <= 2147483647 && validId(project.nodeId) && (project.visibility === "private" || project.visibility === "public"), "Invalid exact GitHub Project.");
  requireBinding(repositoryVisibility === "public" || project.visibility === "private", "GitHub repository and Project visibility do not authorize this link.");
  return { actorId, scope: {
    repository: { id: repository2.id, fullName: repository2.fullName },
    repositoryVisibility,
    issue: { repositoryId: issue.repositoryId, number: issue.number, nodeId: issue.nodeId },
    taskId,
    targetRef,
    project: {
      ownerType: project.ownerType,
      ownerLogin: project.ownerLogin,
      number: project.number,
      nodeId: project.nodeId,
      visibility: project.visibility
    }
  } };
}
function matchingProject(value, selection) {
  return !!value && value.id === selection.nodeId && value.number === selection.number && value.public === (selection.visibility === "public");
}
function graphqlErrorStatus(value) {
  const error = record3(value);
  const extensions = record3(error?.extensions);
  const type = error?.type ?? extensions?.type ?? extensions?.code;
  if (typeof type !== "string") return void 0;
  return graphqlAccess.get(type);
}
async function graphql2(invoke3, query, variables, mutating) {
  const failureKind = mutating ? "indeterminate" : "read";
  const failureMessage = mutating ? "GitHub Project add outcome is unverified. Reconcile the signed attempt before proceeding." : "GitHub Project permission could not be verified.";
  let response;
  try {
    response = await invoke3(
      ["api", "graphql", "--hostname", "github.com", "--method", "POST", "--include", "--input", "-"],
      JSON.stringify({ query, variables })
    );
  } catch {
    throw new GitHubProjectMembershipError(failureKind, failureMessage);
  }
  const head = /^HTTP\/\d+(?:\.\d+)?[ \t]+(\d{3})[^\r\n]*\r?\n/.exec(response.stdout);
  const separator = /\r?\n\r?\n/.exec(response.stdout);
  if (!head || !separator || Buffer.byteLength(response.stdout) > maxResponseBytes) {
    throw new GitHubProjectMembershipError(failureKind, failureMessage);
  }
  const status = Number(head[1]);
  if (accessStatuses.has(status) || requestRefusals.has(status)) {
    throw new GitHubProjectMembershipError("refused", "GitHub refused the exact Project request.", status);
  }
  if (status !== 200) throw new GitHubProjectMembershipError(failureKind, failureMessage, status);
  let envelope;
  try {
    envelope = record3(JSON.parse(response.stdout.slice(separator.index + separator[0].length)));
  } catch {
    throw new GitHubProjectMembershipError(failureKind, failureMessage, status);
  }
  const errors = envelope?.errors;
  if (errors !== void 0 && (!Array.isArray(errors) || errors.length > 0)) {
    if (Array.isArray(errors) && (!mutating || envelope?.data == null)) {
      const statuses = errors.map(graphqlErrorStatus);
      const refused = statuses[0];
      if (refused && statuses.every((code) => code === refused)) {
        throw new GitHubProjectMembershipError("refused", "GitHub denied access to the exact Project request.", refused);
      }
    }
    throw new GitHubProjectMembershipError(failureKind, failureMessage, status);
  }
  const data = record3(envelope?.data);
  if (response.exitCode !== 0 || !data) throw new GitHubProjectMembershipError(failureKind, failureMessage, status);
  return data;
}
function verifyResponse(value, scope, clientMutationId) {
  const result = record3(value);
  const item = record3(result?.item);
  const content = record3(item?.content);
  const repository2 = record3(content?.repository);
  if (result?.clientMutationId !== clientMutationId || item?.__typename !== "ProjectV2Item" || !validId(item.id) || typeof item.isArchived !== "boolean" || !matchingProject(record3(item.project), scope.project) || content?.__typename !== "Issue" || content.id !== scope.issue.nodeId || content.number !== scope.issue.number || repository2?.databaseId !== scope.repository.id || repository2.nameWithOwner !== scope.repository.fullName || repository2.visibility !== scope.repositoryVisibility.toUpperCase()) {
    throw new GitHubProjectMembershipError("indeterminate", "GitHub Project add response did not verify the correlation and exact issue item.", 200);
  }
}
function createGitHubProjectMembershipHost(dependencies) {
  async function verifyActor(expected) {
    let actor;
    try {
      actor = await dependencies.readActor();
    } catch (error) {
      const status = error?.status;
      if (typeof status === "number" && accessStatuses.has(status)) {
        throw new GitHubProjectMembershipError("refused", "GitHub actor access is unavailable.", status);
      }
      throw new GitHubProjectMembershipError("read", "GitHub actor could not be verified.");
    }
    requireBinding(actor === expected, "GitHub authenticated actor differs from the signed Project actor.", 403);
  }
  async function checkPermission({ scope, actorId }) {
    await verifyActor(actorId);
    const selection = scope.project;
    const data = await graphql2(
      dependencies.invoke,
      permissionQuery(selection.ownerType),
      { owner: selection.ownerLogin, projectNumber: selection.number },
      false
    );
    requireBinding(record3(data.viewer)?.databaseId === actorId, "GitHub GraphQL viewer differs from the signed Project actor.", 403);
    const owner = record3(data.projectOwner);
    requireBinding(owner?.__typename === (selection.ownerType === "organization" ? "Organization" : "User") && owner.login === selection.ownerLogin, "GitHub Project owner differs from the approved owner.");
    const project = record3(owner.projectV2);
    requireBinding(matchingProject(project, selection), "GitHub Project identity or visibility differs from the approved Project.");
    if (typeof project.viewerCanUpdate !== "boolean" || typeof project.closed !== "boolean") {
      throw new GitHubProjectMembershipError("read", "GitHub did not provide the current Project permission and state.");
    }
    return project.viewerCanUpdate && !project.closed;
  }
  return {
    readActor: () => dependencies.readActor(),
    observe: (input) => dependencies.readProject(input),
    canAdd: async (input) => checkPermission(exactBinding(input)),
    async addProjectV2ItemById(input) {
      const { clientMutationId } = input;
      requireBinding(typeof clientMutationId === "string" && correlation.test(clientMutationId), "Invalid signed Project add correlation.");
      const binding = exactBinding(input);
      const { scope, actorId } = binding;
      requireBinding(await checkPermission(binding), "GitHub Project update permission is unavailable or the Project is closed.", 403);
      const { repository: repository2, repositoryVisibility, issue, project } = scope;
      const observed = await dependencies.readProject({
        repository: { ...repository2 },
        repositoryVisibility,
        issue: { ...issue },
        project: { ...project }
      });
      requireBinding(observed.state === "linked" || observed.state === "not-linked", "Exact GitHub Project membership could not be verified before adding.");
      requireBinding(
        observed.projectNodeId === project.nodeId && observed.projectVisibility === project.visibility,
        "Observed GitHub Project identity or visibility differs from the approved Project."
      );
      if (observed.state === "linked") {
        requireBinding(validId(observed.itemNodeId) && typeof observed.archived === "boolean", "Existing GitHub Project item is unverified.");
        return;
      }
      await verifyActor(actorId);
      const data = await graphql2(
        dependencies.invoke,
        addQuery,
        { input: { projectId: project.nodeId, contentId: issue.nodeId, clientMutationId } },
        true
      );
      verifyResponse(data.addProjectV2ItemById, scope, clientMutationId);
    }
  };
}
var GitHubProjectMembershipError, ownerName, repoName, nodeId, correlation, maxResponseBytes, accessStatuses, requestRefusals, graphqlAccess, addQuery;
var init_project_membership_github = __esm({
  "src/project-membership-github.ts"() {
    "use strict";
    GitHubProjectMembershipError = class extends Error {
      constructor(kind, message, status) {
        super(message);
        this.kind = kind;
        this.status = status;
        this.name = "GitHubProjectMembershipError";
      }
    };
    ownerName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
    repoName = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
    nodeId = /^[A-Za-z0-9+/_=-]{1,256}$/;
    correlation = /^[a-f0-9]{64}$/;
    maxResponseBytes = 1024 * 1024;
    accessStatuses = /* @__PURE__ */ new Set([401, 403, 404]);
    requestRefusals = /* @__PURE__ */ new Set([400, 422, 429]);
    graphqlAccess = /* @__PURE__ */ new Map([["FORBIDDEN", 403], ["INSUFFICIENT_SCOPES", 403], ["NOT_FOUND", 404], ["UNAUTHORIZED", 401]]);
    addQuery = `mutation CaptainAddProjectV2Item($input: AddProjectV2ItemByIdInput!) {
  addProjectV2ItemById(input: $input) {
    clientMutationId
    item {
      __typename id isArchived
      project { id number public }
      content { __typename ... on Issue { id number repository { databaseId nameWithOwner visibility } } }
    }
  }
}`;
  }
});

// src/issue-progress-github.ts
function object2(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function positiveId(value) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}
function sameRepository(left, right) {
  return left.id === right.id && left.fullName === right.fullName;
}
function assertBinding(condition, kind, message, status) {
  if (!condition) throw new GitHubIssueProgressHostError(kind, message, status);
}
function exactScope(input, kind) {
  const { repository: repository2, issue, visibility, taskId, targetRef } = input;
  assertBinding(
    positiveId(repository2.id) && typeof repository2.fullName === "string" && repoName2.test(repository2.fullName) && !/\/(?:\.|\.\.)$/.test(repository2.fullName) && (visibility === "private" || visibility === "public") && issue.repositoryId === repository2.id && positiveId(issue.number) && typeof issue.nodeId === "string" && nodeId2.test(issue.nodeId),
    kind,
    "Invalid exact GitHub repository or issue for progress comments."
  );
  return {
    repository: { id: repository2.id, fullName: repository2.fullName },
    issue: { repositoryId: issue.repositoryId, number: issue.number, nodeId: issue.nodeId },
    visibility,
    taskId,
    targetRef
  };
}
function boundComment(value, scope, kind) {
  const row = object2(value);
  assertBinding(row && positiveId(row.id) && row.issue_url === apiBase + issueEndpoint(scope) && row.url === apiBase + commentEndpoint(scope, row.id) && typeof row.body === "string" && Buffer.from(row.body, "utf8").toString("utf8") === row.body, kind, "GitHub returned an unverified issue comment.");
  return { id: row.id, body: row.body, actorId: object2(row.user)?.id };
}
function normalizeComment(row, scope, kind) {
  assertBinding(positiveId(row.actorId), kind, "GitHub returned an issue comment without a verified author.");
  return { id: row.id, body: row.body, actorId: row.actorId, repository: { ...scope.repository }, issue: { ...scope.issue } };
}
function validateBody(body, correlation2) {
  assertBinding(typeof correlation2 === "string" && correlationPattern.test(correlation2), "refused", "Invalid progress comment correlation.");
  const trailer = `

<!-- ${markerPrefix}${correlation2} -->`;
  assertBinding(typeof body === "string" && body.endsWith(trailer) && Buffer.byteLength(body) <= 8192 + trailer.length && Buffer.from(body, "utf8").toString("utf8") === body && !body.includes("\0"), "refused", "Invalid approved progress comment body.");
  const text2 = body.slice(0, -trailer.length);
  assertBinding(text2.trim().length > 0 && !text2.includes(markerPrefix), "refused", "Invalid approved progress comment text.");
}
function createGitHubIssueProgressHost(dependencies) {
  async function verifyIssue2(scope, kind) {
    const observed = await dependencies.readIssue({ ...scope.repository }, scope.issue.number);
    assertBinding(sameRepository(observed.repository, scope.repository) && observed.number === scope.issue.number && observed.nodeId === scope.issue.nodeId && observed.visibility === scope.visibility && (observed.state === "open" || observed.state === "closed"), kind, "GitHub issue identity or visibility differs from the approved issue.");
    return observed;
  }
  return {
    readContext: (repository2) => dependencies.readContext(repository2),
    readIssue: (repository2, number) => dependencies.readIssue(repository2, number),
    async listComments(input, correlation2) {
      const scope = exactScope(input, "read");
      assertBinding(typeof correlation2 === "string" && correlationPattern.test(correlation2), "read", "Invalid progress comment correlation.");
      await verifyIssue2(scope, "read");
      const comments = [];
      let lastId = 0;
      for (let page = 1; page <= maxPages2; page++) {
        const query = new URLSearchParams({ per_page: String(pageSize2), page: String(page) });
        const response = await dependencies.api("GET", `${issueEndpoint(scope)}/comments?${query}`);
        assertBinding(Array.isArray(response) && response.length <= pageSize2, "read", "GitHub returned an invalid issue comment page.");
        for (const item of response) {
          const row = boundComment(item, scope, "read");
          if (row.id <= lastId) return { complete: false, comments: [] };
          lastId = row.id;
          if (row.body.includes(correlation2)) comments.push(normalizeComment(row, scope, "read"));
        }
        if (response.length < pageSize2) return { complete: true, comments };
      }
      return { complete: false, comments: [] };
    },
    async readComment(input, id6) {
      const scope = exactScope(input, "read");
      assertBinding(positiveId(id6), "read", "Invalid exact GitHub issue comment number.");
      await verifyIssue2(scope, "read");
      const row = boundComment(await dependencies.api("GET", commentEndpoint(scope, id6)), scope, "read");
      assertBinding(row.id === id6, "read", "GitHub returned an issue comment different from the requested comment.");
      return normalizeComment(row, scope, "read");
    },
    async appendComment(input) {
      const scope = exactScope(input.scope, "refused");
      const { actorId, body, correlation: correlation2 } = input;
      assertBinding(positiveId(actorId), "refused", "Invalid approved GitHub progress actor.");
      validateBody(body, correlation2);
      const issue = await verifyIssue2(scope, "refused");
      assertBinding(issue.state === "open" && issue.locked === false, "refused", "GitHub issue is closed or its unlocked state cannot be verified.");
      const context = await dependencies.readContext({ ...scope.repository });
      assertBinding(
        sameRepository(context.repository, scope.repository) && context.visibility === scope.visibility && context.actorId === actorId,
        "refused",
        "GitHub repository visibility or authenticated actor differs from the approved progress action.",
        403
      );
      const value = await dependencies.api("POST", `${issueEndpoint(scope)}/comments`, { body });
      const posted = normalizeComment(boundComment(value, scope, "indeterminate"), scope, "indeterminate");
      assertBinding(posted.body === body && posted.actorId === actorId, "indeterminate", "GitHub progress append response does not match the approved actor and body.");
    }
  };
}
var GitHubIssueProgressHostError, apiBase, markerPrefix, correlationPattern, repoName2, nodeId2, pageSize2, maxPages2, issueEndpoint, commentEndpoint;
var init_issue_progress_github = __esm({
  "src/issue-progress-github.ts"() {
    "use strict";
    GitHubIssueProgressHostError = class extends Error {
      constructor(kind, message, status) {
        super(message);
        this.kind = kind;
        this.status = status;
        this.name = "GitHubIssueProgressHostError";
      }
    };
    apiBase = "https://api.github.com";
    markerPrefix = "captain-issue-progress:";
    correlationPattern = /^[a-f0-9]{64}$/;
    repoName2 = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
    nodeId2 = /^[A-Za-z0-9+/_=-]{1,256}$/;
    pageSize2 = 100;
    maxPages2 = 10;
    issueEndpoint = (scope) => `/repos/${scope.repository.fullName}/issues/${scope.issue.number}`;
    commentEndpoint = (scope, id6) => `/repos/${scope.repository.fullName}/issues/comments/${id6}`;
  }
});

// src/github-host-transport.ts
import { spawn as spawn4 } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
function runGh(args, input, limit, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn4("gh", args, {
      env: { ...process.env, GH_PROMPT_DISABLED: "1", GH_PAGER: "cat" },
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
      signal
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(Object.assign(new Error("GitHub CLI request timed out"), { code: "ETIMEDOUT" }));
    }, requestTimeout);
    timer.unref();
    const output = [];
    let size = 0;
    child.stdout.on("data", (chunk) => {
      size += chunk.length;
      if (size <= limit) output.push(chunk);
      else {
        clearTimeout(timer);
        child.kill();
        reject(new Error("GitHub response exceeded the bounded output limit"));
      }
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.stdin.on("error", () => {
    });
    child.stdin.end(input);
    child.on("close", (exitCode) => {
      clearTimeout(timer);
      resolve({ stdout: Buffer.concat(output), exitCode });
    });
  });
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}
function object3(value, message) {
  assert(value !== null && typeof value === "object" && !Array.isArray(value), message);
  return value;
}
function assertRepository(repository2) {
  assert(Number.isSafeInteger(repository2?.id) && repository2.id > 0 && typeof repository2.fullName === "string" && repositoryPattern.test(repository2.fullName) && !/\/(?:\.|\.\.)$/.test(repository2.fullName), "Invalid trusted GitHub repository identity");
}
function assertNumber(number) {
  assert(
    typeof number === "number" && Number.isSafeInteger(number) && number > 0,
    "Invalid exact GitHub pull request number"
  );
}
function branchName(ref2) {
  assert(
    typeof ref2 === "string" && ref2.startsWith("refs/heads/") && ref2.length <= 1024,
    "Invalid exact GitHub branch ref"
  );
  const branch = ref2.slice("refs/heads/".length);
  assert(
    !branch.includes("..") && !branch.endsWith(".") && branch.split("/").every((component) => /^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(component) && !component.endsWith(".lock")),
    "Invalid exact GitHub branch ref"
  );
  return branch;
}
function sameRepository2(left, right) {
  return left?.id === right.id && left.fullName === right.fullName;
}
function repositoryFromHost(input) {
  const value = object3(input, "GitHub returned an invalid repository response");
  assert(
    typeof value.id === "number" && typeof value.full_name === "string",
    "GitHub repository response lacks its exact name or ID"
  );
  const repository2 = { id: value.id, fullName: value.full_name };
  assertRepository(repository2);
  return repository2;
}
function normalizeSide(input, allowNullRepository = false) {
  const value = object3(input, "GitHub returned an invalid pull request side");
  assert(
    typeof value.ref === "string" && typeof value.sha === "string" && oidPattern.test(value.sha),
    "GitHub pull request ref or revision is invalid"
  );
  const ref2 = "refs/heads/" + value.ref;
  branchName(ref2);
  const repository2 = value.repo === null && allowNullRepository ? null : repositoryFromHost(value.repo);
  return { repository: repository2, ref: ref2, head: value.sha };
}
function normalizePullRequest(input, repository2) {
  const value = object3(input, "GitHub returned an invalid pull request");
  assertNumber(value.number);
  assert(
    (value.state === "open" || value.state === "closed") && typeof value.draft === "boolean",
    "GitHub returned an invalid pull request state"
  );
  const source2 = normalizeSide(value.head, true);
  const target = normalizeSide(value.base);
  assert(
    target.repository && sameRepository2(target.repository, repository2),
    "GitHub pull request target repository differs from approval"
  );
  const merged = typeof value.merged_at === "string" && Number.isFinite(Date.parse(value.merged_at));
  assert(
    (value.merged_at === null || merged) && (value.merged === void 0 || value.merged === merged),
    "GitHub returned contradictory pull request merge evidence"
  );
  let landed = null;
  if (merged) {
    assert(
      value.state === "closed" && typeof value.merge_commit_sha === "string" && oidPattern.test(value.merge_commit_sha),
      "GitHub pull request lacks an exact landed revision"
    );
    landed = value.merge_commit_sha;
  }
  return {
    number: value.number,
    state: value.state,
    draft: value.draft,
    merged,
    landed,
    source: source2,
    target: { ...target, repository: target.repository }
  };
}
function validateMergeRequest(request) {
  assertRepository(request.repository);
  assertNumber(request.number);
  assert(branchName(request.sourceRef) !== branchName(request.targetRef), "Invalid identical source and target refs");
  assert(typeof request.approvedHead === "string" && oidPattern.test(request.approvedHead), "Invalid approved source OID");
  assert(
    typeof request.commitTitle === "string" && request.commitTitle.trim() && request.commitTitle.length <= 256 && !/[\r\n\0]/.test(request.commitTitle) && !/^\s*Captain-Retirement\s*:/i.test(request.commitTitle),
    "Invalid exact commit title"
  );
  assert(typeof request.nonce === "string" && /^[a-f0-9]{64}$/.test(request.nonce) && typeof request.commitMessage === "string" && Buffer.byteLength(request.commitMessage) <= 64 * 1024 && !request.commitMessage.includes("\0"), "Invalid exact journal commit message");
  const lines = request.commitMessage.replace(/(?:\r?\n)+$/, "").split(/\r?\n/);
  const expected = "Captain-Retirement: " + request.nonce;
  const trailers = lines.filter((line) => /^\s*Captain-Retirement\s*:/i.test(line));
  assert(
    trailers.length === 1 && trailers[0] === expected && lines.at(-1) === expected,
    "Invalid exact journal correlation trailer"
  );
}
function readHttp(response) {
  const head = /^(?:HTTP\/\d+(?:\.\d+)?)[ \t]+(\d{3})[^\r\n]*\r?\n/.exec(response);
  const separator = /\r?\n\r?\n/.exec(response);
  if (!head || !separator) return { status: void 0, body: void 0 };
  const status = Number(head[1]);
  const body = response.slice(separator.index + separator[0].length);
  const headers = response.slice(head[0].length, separator.index);
  const rateLimited = /^x-ratelimit-remaining:[ \t]*0[ \t]*\r?$/im.test(headers) || status === 429 || status === 403 && (/^retry-after:/im.test(headers) || /rate limit/i.test(body));
  try {
    return { status, body: JSON.parse(body), rateLimited };
  } catch {
    return { status, body: void 0, rateLimited };
  }
}
function createGitHubHostTransport(invoke3 = runGhApi, invokeEvidence = runGhEvidence) {
  function indeterminate(status) {
    return new GitHubHostError(
      "indeterminate",
      "GitHub squash outcome is unproven. Reconcile the durable attempt with a fresh read before any further action.",
      status
    );
  }
  async function api(method, endpoint, body, control) {
    const args = [
      "api",
      "--hostname",
      "github.com",
      "--method",
      method,
      "--include",
      "--header",
      "Accept: application/vnd.github+json",
      "--header",
      "X-GitHub-Api-Version: " + apiVersion,
      endpoint
    ];
    if (body !== void 0) args.push("--input", "-");
    for (let attempt = 0; ; attempt++) {
      const mayRetry = !control && method === "GET" && attempt < 2;
      let response;
      control?.beforeRequest();
      try {
        const input = body === void 0 ? void 0 : JSON.stringify(body);
        response = control ? await invoke3(args, input, control.signal) : await invoke3(args, input);
      } catch (error) {
        if (mayRetry && transientReadErrors.has(error?.code ?? "")) {
          await delay(50 * 2 ** attempt);
          continue;
        }
        if (method === "POST") throw new GitHubHostError("indeterminate", "GitHub publication outcome is uncertain.");
        throw method === "PUT" ? indeterminate() : new GitHubHostError("read", "GitHub authenticated read failed");
      }
      const { status, body: result, rateLimited } = readHttp(response.stdout);
      if (rateLimited) control?.exhaustedRateLimit();
      if (status === (method === "POST" && endpoint !== "graphql" ? 201 : 200) && response.exitCode === 0 && result !== void 0) return result;
      if (method === "POST") {
        const refused = status !== void 0 && [400, 401, 403, 404, 409, 422].includes(status);
        throw new GitHubHostError(
          refused ? "refused" : "indeterminate",
          refused ? "GitHub refused the publication action." : "GitHub publication outcome is uncertain.",
          status
        );
      }
      if (method === "PUT") {
        const refusal = status === void 0 ? void 0 : refusedStatuses.get(status);
        if (refusal) throw new GitHubHostError("refused", refusal, status);
        throw indeterminate(status);
      }
      if (!mayRetry || !status || !transientReadStatuses.has(status)) {
        throw new GitHubHostError("read", "GitHub authenticated read did not return a valid result", status);
      }
      await delay(50 * 2 ** attempt);
    }
  }
  async function repositoryMetadata(repository2, control) {
    assertRepository(repository2);
    const endpoint = "/repos/" + repository2.fullName;
    const metadata2 = object3(await api("GET", endpoint, void 0, control), "GitHub returned invalid repository metadata");
    const hostRepository = repositoryFromHost(metadata2);
    assert(sameRepository2(hostRepository, repository2), "GitHub repository differs from its trusted repository identity");
    return { endpoint, metadata: metadata2 };
  }
  async function openActionsRepository(repository2, control) {
    const { endpoint } = await repositoryMetadata(repository2, control);
    const runs = endpoint + "/actions/runs";
    const get = (resource) => api("GET", resource, void 0, control);
    const run2 = (id6) => {
      assertNumber(id6);
      return runs + "/" + id6;
    };
    const attempt = (id6, number) => {
      assertNumber(number);
      return run2(id6) + "/attempts/" + number;
    };
    const pages = (page, perPage) => {
      assertNumber(page);
      assertNumber(perPage);
      assert(page <= 100 && perPage <= 100, "Actions pagination exceeds the read bound");
      return { per_page: String(perPage), page: String(page) };
    };
    return {
      listRuns(start, end, page, perPage) {
        const utc = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
        assert(utc.test(start) && utc.test(end) && start < end, "Invalid Actions creation window");
        return get(runs + "?" + new URLSearchParams({ created: start + ".." + end, ...pages(page, perPage) }));
      },
      readRun: (id6) => get(run2(id6)),
      readAttempt: (id6, number) => get(attempt(id6, number)),
      listJobs: (id6, number, page, perPage) => get(attempt(id6, number) + "/jobs?" + new URLSearchParams(pages(page, perPage))),
      listArtifacts: (id6, page, perPage) => get(run2(id6) + "/artifacts?" + new URLSearchParams(pages(page, perPage))),
      readWorkflowDefinition(path9, revision2) {
        assert(githubWorkflowPath.test(path9) && oidPattern.test(revision2), "Actions workflow definition needs an exact path and revision");
        return get(endpoint + "/contents/" + path9 + "?ref=" + revision2);
      }
    };
  }
  async function verifyRepository(repository2) {
    assertRepository(repository2);
    await verifyActor();
    return (await repositoryMetadata(repository2)).endpoint;
  }
  async function verifyActor() {
    const identity = object3(await api("GET", "/user"), "GitHub authentication did not identify a user");
    assert(
      typeof identity.id === "number" && Number.isSafeInteger(identity.id) && identity.id > 0,
      "GitHub authentication did not identify a user"
    );
    return identity.id;
  }
  function verifiedVisibility(metadata2) {
    const visibility = metadata2.visibility;
    assert(
      (visibility === "public" || visibility === "private") && metadata2.private === (visibility === "private"),
      "GitHub repository visibility is unavailable or unsupported"
    );
    return visibility;
  }
  function normalizeIssue(issue, repository2, visibility, number) {
    assert(Number.isSafeInteger(number) && number > 0, "Invalid exact GitHub issue number");
    const repositoryUrl = `https://api.github.com/repos/${repository2.fullName}`;
    assert(
      !Object.hasOwn(issue, "pull_request") && issue.number === number && issue.repository_url === repositoryUrl,
      "GitHub issue differs from the exact requested repository and issue"
    );
    assert(
      typeof issue.node_id === "string" && /^[A-Za-z0-9+/_=-]{1,256}$/.test(issue.node_id) && typeof issue.title === "string" && (issue.body === null || typeof issue.body === "string") && (issue.state === "open" || issue.state === "closed") && typeof issue.locked === "boolean",
      "GitHub returned incomplete issue metadata"
    );
    let milestoneNumber = null;
    if (issue.milestone !== null) {
      const milestone = object3(issue.milestone, "GitHub returned invalid issue milestone metadata");
      assert(
        typeof milestone.number === "number" && Number.isSafeInteger(milestone.number) && milestone.number > 0,
        "GitHub returned an invalid issue milestone number"
      );
      milestoneNumber = milestone.number;
    }
    return {
      repository: repository2,
      visibility,
      number,
      nodeId: issue.node_id,
      title: issue.title,
      body: issue.body ?? "",
      state: issue.state,
      locked: issue.locked,
      milestoneNumber
    };
  }
  async function issueRepositoryContext(repository2) {
    const { endpoint, metadata: metadata2 } = await repositoryMetadata(repository2);
    const visibility = verifiedVisibility(metadata2);
    assert(metadata2.has_issues === true, "GitHub repository issues are unavailable or disabled");
    return { endpoint, visibility };
  }
  async function readIssueResponse(repository2, number) {
    assert(Number.isSafeInteger(number) && number > 0, "Invalid exact GitHub issue number");
    const { endpoint, visibility } = await issueRepositoryContext(repository2);
    const row = object3(await api("GET", `${endpoint}/issues/${number}`), "GitHub returned invalid issue metadata");
    return { row, visibility };
  }
  async function readIssue(repository2, number) {
    const { row, visibility } = await readIssueResponse(repository2, number);
    return normalizeIssue(row, repository2, visibility, number);
  }
  function publishedIssue(row, repository2, visibility, number) {
    const { nodeId: nodeId3, title, body, state } = normalizeIssue(row, repository2, visibility, number);
    const actor = object3(row.user, "GitHub issue has no authenticated author identity");
    assert(typeof actor.id === "number" && Number.isSafeInteger(actor.id) && actor.id > 0, "GitHub issue has an invalid author identity");
    return { repository: repository2, visibility, actorId: actor.id, number, nodeId: nodeId3, state, title, body };
  }
  async function readIssueContext(repository2) {
    assertRepository(repository2);
    const actorId = await verifyActor();
    const { visibility } = await issueRepositoryContext(repository2);
    return { repository: repository2, visibility, actorId };
  }
  const issuePublication = {
    readContext: readIssueContext,
    async listIssues(repository2, correlation2) {
      assert(/^[a-f0-9]{64}$/.test(correlation2), "Invalid GitHub issue operation correlation");
      const { endpoint, visibility } = await issueRepositoryContext(repository2);
      const issues = /* @__PURE__ */ new Map();
      for (let page = 1; page <= maxIssuePages; page++) {
        const query = new URLSearchParams({ state: "all", sort: "created", direction: "asc", per_page: String(issuePageSize), page: String(page) });
        const response = await api("GET", `${endpoint}/issues?${query}`);
        assert(Array.isArray(response) && response.length <= issuePageSize, "GitHub returned an invalid issue listing");
        for (const item of response) {
          const row = object3(item, "GitHub returned an invalid issue listing row");
          if (Object.hasOwn(row, "pull_request")) continue;
          assert(typeof row.number === "number", "GitHub returned an issue without a number");
          if (issues.has(row.number)) return { complete: false, issues: [...issues.values()] };
          issues.set(row.number, publishedIssue(row, repository2, visibility, row.number));
        }
        if (response.length < issuePageSize) return { complete: true, issues: [...issues.values()] };
      }
      return { complete: false, issues: [...issues.values()] };
    },
    async readIssue(repository2, number) {
      const { row, visibility } = await readIssueResponse(repository2, number);
      return publishedIssue(row, repository2, visibility, number);
    },
    async createIssue(input) {
      const { repository: repository2, visibility, actorId, title, body } = input;
      assert(title.trim() === title && title.length > 0 && title.length <= 256 && !/[\r\n\x00]/.test(title) && body.trim().length > 0 && body.length <= 65536 && !body.includes("\0"), "Invalid approved GitHub issue text");
      const current = await readIssueContext(repository2);
      assert(current.actorId === actorId && current.visibility === visibility, "GitHub issue actor or visibility changed before publication");
      await api("POST", `/repos/${repository2.fullName}/issues`, { title, body });
    }
  };
  async function readPullRequest(repository2, number) {
    assertNumber(number);
    const endpoint = await verifyRepository(repository2);
    const value = normalizePullRequest(await api("GET", endpoint + "/pulls/" + number), repository2);
    assert(value.number === number, "GitHub returned a pull request different from the exact requested number");
    return value;
  }
  async function readTopicHead(repository2, ref2) {
    const branch = branchName(ref2);
    const endpoint = await verifyRepository(repository2);
    let response;
    try {
      response = await api("GET", endpoint + "/git/ref/heads/" + encodeURIComponent(branch));
    } catch (error) {
      if (error instanceof GitHubHostError && error.status === 404) return null;
      throw error;
    }
    const result = object3(response, "GitHub returned an invalid branch response");
    const commit = object3(result.object, "GitHub branch response lacks a commit object");
    assert(
      result.ref === ref2 && commit.type === "commit" && typeof commit.sha === "string" && oidPattern.test(commit.sha),
      "GitHub branch response lacks the exact ref or commit"
    );
    return commit.sha;
  }
  function evidenceReader(ref2) {
    branchName(ref2);
    return {
      async getRepository(repository2) {
        assertRepository(repository2);
        await verifyActor();
        const { metadata: metadata2 } = await repositoryMetadata(repository2);
        return { repository: repository2, visibility: verifiedVisibility(metadata2) };
      },
      async readArtifact({ repository: repository2, commit, path: path9 }) {
        assert(oidPattern.test(commit), "Invalid exact GitHub evidence revision");
        assert(validArtifactPath(path9), "Invalid exact GitHub evidence path");
        const head = await readTopicHead(repository2, ref2);
        assert(head, "GitHub evidence ref is unavailable");
        const endpoint = "/repos/" + repository2.fullName;
        if (head !== commit) {
          const comparison = object3(
            await api("GET", `${endpoint}/compare/${commit}...${head}?per_page=1&page=1`),
            "GitHub did not verify evidence ancestry"
          );
          const base = object3(comparison.base_commit, "GitHub comparison has no exact base");
          const mergeBase = object3(comparison.merge_base_commit, "GitHub comparison has no exact merge base");
          assert(
            comparison.status === "ahead" && base.sha === commit && mergeBase.sha === commit,
            "GitHub evidence revision is not reachable from the configured ref"
          );
        }
        const relative = path9.split("/").map(encodeURIComponent).join("/");
        const { stdout, exitCode } = await invokeEvidence([
          "api",
          "--hostname",
          "github.com",
          "--method",
          "GET",
          "--include",
          "--header",
          "Accept: application/vnd.github.raw+json",
          "--header",
          "X-GitHub-Api-Version: " + apiVersion,
          `${endpoint}/contents/${relative}?ref=${commit}`
        ]);
        const header = stdout.subarray(0, maxEvidenceHeaderBytes).toString("latin1");
        const separator = /\r?\n\r?\n/.exec(header);
        assert(
          exitCode === 0 && /^HTTP\/\d+(?:\.\d+)?[ \t]+200\b/.test(header) && separator,
          "GitHub did not return the exact evidence payload"
        );
        const bytes = stdout.subarray(separator.index + separator[0].length);
        assert(bytes.length <= maxEvidenceBytes, "GitHub evidence payload exceeded the bounded byte limit");
        assert(await readTopicHead(repository2, ref2) === head, "GitHub evidence ref changed during retrieval");
        return { repository: repository2, commit, path: path9, bytes };
      }
    };
  }
  async function readPolicyBlob(repository2, commit) {
    assert(oidPattern.test(commit), "Invalid exact GitHub policy revision");
    const { endpoint, metadata: metadata2 } = await repositoryMetadata(repository2);
    const value = object3(await api("GET", `${endpoint}/git/commits/${commit}`), "Invalid hosted policy commit");
    const tree = object3(value.tree, "Hosted policy commit has no tree");
    assert(value.sha === commit && typeof tree.sha === "string" && oidPattern.test(tree.sha), "Hosted policy commit changed");
    async function treeEntry(oid3, entry2, type, mode) {
      const content = object3(await api("GET", `${endpoint}/git/trees/${oid3}`), "Invalid hosted policy tree");
      assert(content.sha === oid3 && content.truncated === false && Array.isArray(content.tree), "Hosted policy tree is incomplete");
      const entries2 = content.tree.map((value2) => object3(value2, "Invalid hosted policy tree entry")).filter((value2) => value2.path === entry2);
      const [selected] = entries2;
      assert(entries2.length === 1 && selected.type === type && selected.mode === mode && typeof selected.sha === "string" && oidPattern.test(selected.sha), "Hosted policy path is unavailable or not a regular file");
      return selected.sha;
    }
    const directory = await treeEntry(tree.sha, ".captain-sdlc", "tree", "040000");
    const blob = await treeEntry(directory, "codex-policy.json", "blob", "100644");
    return { repository: repository2, visibility: verifiedVisibility(metadata2), blob };
  }
  function draftPull(raw, repository2) {
    const pull = normalizePullRequest(raw, repository2);
    const row = object3(raw, "GitHub returned invalid draft metadata");
    assert(row.body === null || typeof row.body === "string", "GitHub returned an invalid draft body");
    const body = row.body ?? "";
    return {
      number: pull.number,
      repository: repository2,
      sourceRepository: pull.source.repository,
      sourceRef: pull.source.ref,
      targetRef: pull.target.ref,
      sourceHead: pull.source.head,
      targetHead: pull.target.head,
      state: pull.state,
      draft: pull.draft,
      body,
      correlation: draftPublicationCorrelation(body)
    };
  }
  function draftComment(raw) {
    const row = object3(raw, "GitHub returned invalid checkpoint metadata");
    assertNumber(row.id);
    assert(typeof row.body === "string", "GitHub returned an invalid checkpoint comment");
    return { id: row.id, body: row.body, correlation: draftPublicationCorrelation(row.body) };
  }
  const readProject = createGitHubNativeProjectReader(invoke3);
  return {
    openActionsRepository,
    async changeDraft(input, effect, authorize) {
      const { repository: repository2, pullNumber } = input;
      assertRepository(repository2);
      assertNumber(pullNumber);
      const restoring = effect === "restore";
      const p = object3(await api("GET", "/repos/" + repository2.fullName + "/pulls/" + pullNumber), "Missing PR");
      const exact = (side, ref2, head) => {
        const value = object3(side, "Invalid PR branch");
        return object3(value.repo, "Missing PR repository").id === repository2.id && value.ref === branchName(ref2) && value.sha === head && oidPattern.test(head);
      };
      assert(
        (restoring || effect === "ready") && p.number === pullNumber && p.state === "open" && p.auto_merge === null && p.draft === !restoring && typeof p.node_id === "string" && /^[A-Za-z0-9_=-]+$/.test(p.node_id) && p.merge_commit_sha === input.mergeHead && oidPattern.test(input.mergeHead) && exact(p.head, input.sourceRef, input.sourceHead) && exact(p.base, input.targetRef, input.targetHead),
        "Draft transition pins changed"
      );
      const action2 = restoring ? "convertPullRequestToDraft" : "markPullRequestReadyForReview";
      const query = "mutation($id:ID!){" + action2 + "(input:{pullRequestId:$id}){pullRequest{id isDraft}}}";
      assert(await authorize(), "Draft transition authority withdrawn");
      const outcome = object3(await api("POST", "graphql", { query, variables: { id: p.node_id } }), "Unknown draft status");
      const data = object3(outcome.data, "Missing transition readback");
      const changed = object3(object3(data[action2], "Missing transition").pullRequest, "Missing changed PR");
      assert(!outcome.errors && changed.id === p.node_id && changed.isDraft === restoring, "Unconfirmed draft transition");
    },
    draftReader(repository2) {
      assertRepository(repository2);
      const root = "repos/" + repository2.fullName;
      return async (args) => {
        const [apiName, endpoint] = args;
        assert(apiName === "api" && args.length === 2 && (endpoint === root || endpoint.startsWith(root + "/")) && !/[\s\\#]|\.\.|%(?:25|2e|5c|00|0a|0d)/i.test(endpoint), "Invalid draft repository read");
        return JSON.stringify(await api("GET", "/" + endpoint));
      };
    },
    readPullRequest,
    readTopicHead,
    tasks: { readIssue, readProject, readPolicyBlob },
    issuePublication,
    issueProgress: createGitHubIssueProgressHost({ api, readIssue, readContext: readIssueContext }),
    projectMembership: createGitHubProjectMembershipHost({ invoke: invoke3, readActor: verifyActor, readProject }),
    evidenceReader,
    draft: {
      readRef: readTopicHead,
      async listPulls(repository2, sourceRef, targetRef) {
        const endpoint = await verifyRepository(repository2);
        const owner = repository2.fullName.split("/", 1)[0];
        const query = new URLSearchParams({
          state: "all",
          head: `${owner}:${branchName(sourceRef)}`,
          base: branchName(targetRef),
          per_page: "100",
          page: "1"
        });
        const items = await api("GET", `${endpoint}/pulls?${query}`);
        assert(Array.isArray(items) && items.length <= 100, "GitHub returned an invalid draft listing");
        const pulls = items.map((item) => draftPull(item, repository2));
        assert(new Set(pulls.map((pull) => pull.number)).size === pulls.length, "GitHub draft listing returned duplicate PRs");
        return { complete: items.length < 100, pulls };
      },
      async createDraft(input) {
        const { repository: repository2, sourceRef, targetRef, sourceHead, targetHead, title, body, correlation: correlation2 } = input;
        assert(draftPublicationCorrelation(body) === correlation2 && oidPattern.test(sourceHead) && oidPattern.test(targetHead), "Invalid exact GitHub draft request");
        const [source2, target] = await Promise.all([readTopicHead(repository2, sourceRef), readTopicHead(repository2, targetRef)]);
        if (source2 !== sourceHead || target !== targetHead) throw new GitHubHostError("refused", "GitHub ref pins changed before draft creation.");
        const endpoint = await verifyRepository(repository2);
        return draftPull(await api("POST", `${endpoint}/pulls`, { head: branchName(sourceRef), base: branchName(targetRef), title, body, draft: true }), repository2);
      },
      async listComments(repository2, pullNumber) {
        assertNumber(pullNumber);
        const endpoint = await verifyRepository(repository2);
        const items = await api("GET", `${endpoint}/issues/${pullNumber}/comments?per_page=100&page=1`);
        assert(Array.isArray(items) && items.length <= 100, "GitHub returned an invalid checkpoint comment listing");
        const comments = items.map(draftComment);
        assert(new Set(comments.map((comment) => comment.id)).size === comments.length, "GitHub checkpoint listing returned duplicate comments");
        return { complete: items.length < 100, comments };
      },
      async appendComment({ repository: repository2, pullNumber, body, correlation: correlation2 }) {
        assertNumber(pullNumber);
        assert(draftPublicationCorrelation(body) === correlation2, "Invalid exact GitHub checkpoint request");
        const endpoint = await verifyRepository(repository2);
        return draftComment(await api("POST", `${endpoint}/issues/${pullNumber}/comments`, { body }));
      }
    },
    async observeRepository(fullName) {
      assert(repositoryPattern.test(fullName) && !/\/(?:\.|\.\.)$/.test(fullName), "Invalid GitHub repository name");
      const endpoint = "/repos/" + fullName;
      const [identity, repoResult] = await Promise.all([api("GET", "/user"), api("GET", endpoint)]);
      const actor = object3(identity, "GitHub authentication did not identify a user");
      assert(typeof actor.id === "number" && Number.isSafeInteger(actor.id) && actor.id > 0, "GitHub authentication did not identify a user");
      const repository2 = repositoryFromHost(repoResult);
      assert(repository2.fullName.toLowerCase() === fullName.toLowerCase(), "GitHub observation did not return the configured repository");
      const [branchPage, pullPage] = await Promise.all([
        api("GET", `${endpoint}/branches?per_page=100&page=1`),
        api("GET", `${endpoint}/pulls?state=all&sort=updated&direction=desc&per_page=100&page=1`)
      ]);
      assert(
        Array.isArray(branchPage) && branchPage.length <= 100 && Array.isArray(pullPage) && pullPage.length <= 100,
        "Invalid bounded GitHub inventory response"
      );
      const refs = /* @__PURE__ */ new Set();
      const branches = branchPage.map((raw) => {
        const item = object3(raw, "GitHub repository observation returned an invalid branch");
        const commit = object3(item.commit, "GitHub repository observation lacks a branch commit");
        assert(typeof item.name === "string" && typeof commit.sha === "string" && oidPattern.test(commit.sha), "GitHub branch ref or head is invalid");
        const ref2 = `refs/heads/${item.name}`;
        branchName(ref2);
        assert(!refs.has(ref2), "GitHub inventory returned a duplicate branch");
        refs.add(ref2);
        return { ref: ref2, head: commit.sha };
      });
      const pulls = pullPage.map((raw) => normalizePullRequest(raw, repository2));
      assert(new Set(pulls.map((pull) => pull.number)).size === pulls.length, "GitHub inventory returned a duplicate pull request");
      return { repository: repository2, branches, pulls, complete: branchPage.length < 100 && pullPage.length < 100 };
    },
    async readCommitTree(repository2, oid3) {
      assert(oidPattern.test(oid3), "GitHub commit verification requires an exact object ID");
      const endpoint = await verifyRepository(repository2);
      const commit = object3(await api("GET", `${endpoint}/git/commits/${oid3}`), "Invalid hosted Git commit");
      const tree = object3(commit.tree, "Hosted Git commit has no tree");
      assert(
        commit.sha === oid3 && typeof tree.sha === "string" && oidPattern.test(tree.sha),
        "Hosted Git commit tree differs from the exact requested commit"
      );
      return tree.sha;
    },
    async assertRequiredChecks(repository2, head, checks) {
      const endpoint = await verifyRepository(repository2);
      assert(oidPattern.test(head) && checks.length > 0, "Hosted verification requires exact configured checks at the approved HEAD");
      const verified = [];
      for (const check of checks) {
        const query = new URLSearchParams({ check_name: check.name, app_id: String(check.appId), filter: "latest", per_page: "2" });
        const result = object3(await api("GET", `${endpoint}/commits/${head}/check-runs?${query}`), "Invalid hosted check response");
        assert(
          result.total_count === 1 && Array.isArray(result.check_runs) && result.check_runs.length === 1,
          `Hosted check ${check.name} is missing or ambiguous`
        );
        const current = object3(result.check_runs[0], "Invalid hosted check run");
        const app = object3(current.app, "Hosted verification does not identify its check app");
        assert(typeof current.id === "number" && Number.isSafeInteger(current.id) && app.id === check.appId && current.name === check.name && current.head_sha === head && current.status === "completed" && current.conclusion === "success", `Hosted check ${check.name} has no success at the approved HEAD`);
        verified.push({ ...check, id: current.id, head });
      }
      return verified;
    },
    async readBranchHead(repository2, ref2) {
      const head = await readTopicHead(repository2, ref2);
      if (!head) throw new GitHubHostError("read", "The requested GitHub destination ref is absent.", 404);
      return head;
    },
    async listOpenPullRequests(repository2) {
      const endpoint = await verifyRepository(repository2);
      const opened = /* @__PURE__ */ new Map();
      for (let page = 1; page <= 100; page++) {
        const values = await api("GET", endpoint + "/pulls?state=open&sort=created&direction=asc&per_page=100&page=" + page);
        assert(Array.isArray(values) && values.length <= 100, "GitHub returned an invalid open pull request page");
        for (const raw of values) {
          const value = normalizePullRequest(raw, repository2);
          assert(
            value.state === "open" && !value.merged && !opened.has(value.number),
            "GitHub open pull request pagination changed; refresh dependency evidence"
          );
          opened.set(value.number, value);
        }
        if (values.length < 100) return [...opened.values()];
      }
      throw new Error("GitHub open pull request list exceeded its bounded page count");
    },
    async mergeSquash(request) {
      const { repository: repository2, number, sourceRef, targetRef, approvedHead, commitTitle, commitMessage } = request;
      try {
        validateMergeRequest(request);
        const value = await readPullRequest(repository2, number);
        assert(
          value.state === "open" && !value.draft && !value.merged && sameRepository2(value.source.repository, repository2) && value.source.ref === sourceRef && value.source.head === approvedHead && value.target.ref === targetRef && (request.approvedBase === void 0 || value.target.head === request.approvedBase),
          "GitHub pull request binding no longer matches the approved squash"
        );
        await request.beforeSubmit?.();
      } catch (error) {
        const reason = error instanceof Error ? error.message : "the host verification failed";
        throw new GitHubHostError(
          "refused",
          `Hosted squash preflight refused the request before submission: ${reason}`,
          error instanceof GitHubHostError ? error.status : void 0
        );
      }
      const result = await api("PUT", "/repos/" + repository2.fullName + "/pulls/" + number + "/merge", {
        sha: approvedHead,
        merge_method: "squash",
        commit_title: commitTitle,
        commit_message: commitMessage
      });
      if (result === null || typeof result !== "object" || !("merged" in result) || result.merged !== true || !("sha" in result) || typeof result.sha !== "string" || !oidPattern.test(result.sha)) throw indeterminate(200);
      return { method: "squash", repository: repository2, pullRequest: number, sourceHead: approvedHead, landed: result.sha };
    }
  };
}
var githubWorkflowPath, apiVersion, requestTimeout, maxResponseBytes2, maxEvidenceBytes, maxEvidenceHeaderBytes, issuePageSize, maxIssuePages, transientReadStatuses, transientReadErrors, oidPattern, repositoryPattern, refusedStatuses, GitHubHostError, runGhApi, runGhEvidence;
var init_github_host_transport = __esm({
  "src/github-host-transport.ts"() {
    "use strict";
    init_draft_publication();
    init_github_native_project();
    init_project_membership_github();
    init_issue_progress_github();
    init_task_evidence();
    githubWorkflowPath = /^\.github\/workflows\/[A-Za-z0-9_.-]{1,120}\.ya?ml$/;
    apiVersion = "2022-11-28";
    requestTimeout = 3e4;
    maxResponseBytes2 = 8 * 1024 * 1024;
    maxEvidenceBytes = 9e6;
    maxEvidenceHeaderBytes = 65536;
    issuePageSize = 100;
    maxIssuePages = 10;
    transientReadStatuses = /* @__PURE__ */ new Set([408, 429, 500, 502, 503, 504]);
    transientReadErrors = /* @__PURE__ */ new Set(["EAGAIN", "EBUSY", "ECONNRESET", "ETIMEDOUT"]);
    oidPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
    repositoryPattern = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
    refusedStatuses = /* @__PURE__ */ new Map([
      [403, "GitHub refused permission or repository policy for the squash request"],
      [404, "GitHub could not resolve the approved pull request"],
      [405, "GitHub refused to merge under the current pull request rules"],
      [409, "GitHub refused the squash because the approved pull request head changed"],
      [422, "GitHub rejected the squash request"]
    ]);
    GitHubHostError = class extends Error {
      kind;
      status;
      constructor(kind, message, status) {
        super(message);
        this.name = "GitHubHostError";
        this.kind = kind;
        this.status = status;
      }
    };
    runGhApi = async (args, input, signal) => {
      const { stdout, exitCode } = await runGh(args, input, maxResponseBytes2, signal);
      return { stdout: stdout.toString("utf8"), exitCode };
    };
    runGhEvidence = (args) => runGh(args, void 0, maxEvidenceBytes + maxEvidenceHeaderBytes);
  }
});

// src/metrics/hosted-actions-collector.ts
var hosted_actions_collector_exports = {};
__export(hosted_actions_collector_exports, {
  collectHostedActions: () => collectHostedActions,
  hostedActionsQuerySchema: () => hostedActionsQuerySchema,
  hostedActionsSnapshotSchema: () => hostedActionsSnapshotSchema
});
function fields(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}
function validated(schema, value) {
  const result = schema.safeParse(value);
  return result.success ? result.data : null;
}
function iso(value) {
  return new Date(value).toISOString();
}
function time(value) {
  const parsed = validated(timestamp5, value);
  return parsed && iso(parsed);
}
function records(value, cap) {
  return Array.isArray(value) ? value.slice(0, cap) : [];
}
function projectRun(value, selected) {
  const run2 = fields(value), repository2 = fields(run2.repository);
  if (repository2.id !== selected.id || repository2.full_name !== selected.fullName) return null;
  const pullRequests = records(run2.pull_requests, 32).flatMap((raw) => {
    const pull = fields(raw), head = fields(pull.head), base = fields(pull.base);
    const projected = validated(pullSchema, {
      number: pull.number,
      headSha: validated(oid2, head.sha),
      headRef: validated(publicText, head.ref),
      headRepositoryId: validated(id5, fields(head.repo).id),
      baseSha: validated(oid2, base.sha),
      baseRef: validated(publicText, base.ref),
      baseRepositoryId: validated(id5, fields(base.repo).id)
    });
    return projected ? [projected] : [];
  });
  const referencedWorkflows = records(run2.referenced_workflows, 32).flatMap((raw) => {
    const row = fields(raw);
    const entry2 = validated(referencedWorkflowSchema, { path: row.path, sha: row.sha });
    return entry2 ? [entry2] : [];
  });
  return validated(runHeaderSchema, {
    id: run2.id,
    workflowId: run2.workflow_id,
    path: validated(publicText, run2.path),
    event: run2.event,
    headSha: run2.head_sha,
    headBranch: validated(publicText, run2.head_branch),
    headRepositoryId: validated(id5, fields(run2.head_repository).id),
    createdAt: time(run2.created_at),
    updatedAt: time(run2.updated_at),
    status: run2.status,
    conclusion: validated(publicText, run2.conclusion),
    runAttempt: run2.run_attempt,
    url: "https://github.com/" + selected.fullName + "/actions/runs/" + run2.id,
    pullRequests,
    referencedWorkflows,
    startedAt: time(run2.run_started_at),
    checkSuiteId: validated(id5, run2.check_suite_id)
  });
}
function projectJob(value, repository2, runId, attempt) {
  const job = fields(value);
  if (job.run_id !== runId || job.run_attempt !== void 0 && job.run_attempt !== attempt) return null;
  const checkPrefix = "https://api.github.com/repos/" + repository2.fullName.toLowerCase() + "/check-runs/";
  const check = typeof job.check_run_url === "string" && job.check_run_url.toLowerCase().startsWith(checkPrefix) ? job.check_run_url.slice(checkPrefix.length) : "";
  const steps = records(job.steps, 128).flatMap((raw) => {
    const step = fields(raw);
    const projected = validated(stepSchema, {
      number: step.number,
      name: step.name,
      status: step.status,
      conclusion: validated(publicText, step.conclusion),
      startedAt: time(step.started_at),
      completedAt: time(step.completed_at)
    });
    return projected ? [projected] : [];
  });
  return validated(jobSchema, {
    id: job.id,
    name: job.name,
    headSha: validated(oid2, job.head_sha),
    status: job.status,
    conclusion: validated(publicText, job.conclusion),
    createdAt: time(job.created_at),
    startedAt: time(job.started_at),
    completedAt: time(job.completed_at),
    url: "https://github.com/" + repository2.fullName + "/actions/runs/" + runId + "/job/" + job.id,
    labels: records(job.labels, 32).map((value2) => validated(publicText, value2)).filter((value2) => value2 !== null),
    runnerId: validated(id5, job.runner_id),
    runnerGroupId: validated(id5, job.runner_group_id),
    checkRunId: /^\d+$/.test(check) ? validated(id5, Number(check)) : null,
    steps
  });
}
async function readPages({ pageSize: pageSize3, pages, rows, key: key2 }, read, project) {
  const items = /* @__PURE__ */ new Map();
  const conflicts = /* @__PURE__ */ new Set();
  let available = false, complete = false, consistent = true, previousTotal;
  for (let page = 1; page <= pages; page++) {
    const raw = fields(await read(page)), total = validated(count4, raw.total_count), values = raw[key2];
    if (!Array.isArray(values) || values.length > pageSize3 || total === null) break;
    if (previousTotal !== void 0 && previousTotal !== total) consistent = false;
    previousTotal = total;
    available = true;
    for (const value of values) {
      const next = project(value);
      if (!next) {
        consistent = false;
        continue;
      }
      if (conflicts.has(next.id)) continue;
      const previous = items.get(next.id);
      if (previous && JSON.stringify(previous) !== JSON.stringify(next)) {
        conflicts.add(next.id);
        items.delete(next.id);
      } else if (items.size < rows || previous) {
        items.set(next.id, next);
      }
    }
    if (values.length < pageSize3 || items.size >= total) {
      complete = consistent && conflicts.size === 0 && items.size === total && (key2 !== "workflow_runs" || total < 1e3);
      break;
    }
    if (items.size >= rows) break;
  }
  return { values: [...items.values()], available, complete };
}
function priorAttempt(previous, current, number, now, ttl) {
  if (!previous || current.status !== "completed" || !ttl) return;
  const { attempts, artifacts: _artifacts, workflowDefinitions: _definitions, ...facts } = previous;
  if (JSON.stringify(facts) !== JSON.stringify(current)) return;
  const candidate = attempts.find((attempt) => attempt.number === number && attempt.complete && attempt.status === "completed" && attempt.headSha === current.headSha && attempt.source);
  if (!candidate) return;
  const age = now - Date.parse(candidate.readAt);
  if (age >= 0 && age < ttl) return candidate;
}
async function enrichSeed(run2, repository2, reader, limits, read, gap, definitions) {
  const repositoryPath = "/repos/" + repository2.fullName;
  const actionsPath = repositoryPath + "/actions/runs/" + run2.id;
  const githubUrl = "https://github.com/" + repository2.fullName;
  const artifactsPath = (page) => actionsPath + "/artifacts?" + new URLSearchParams({
    per_page: String(limits.pageSize),
    page: String(page)
  });
  const artifacts = await readPages({
    pageSize: limits.pageSize,
    pages: limits.jobPages,
    rows: maxArtifactsPerSeed,
    key: "artifacts"
  }, (page) => read(artifactsPath(page), () => reader.listArtifacts(run2.id, page, limits.pageSize)), (raw) => {
    const artifact = fields(raw);
    const digest8 = typeof artifact.digest === "string" && /^sha256:[a-f0-9]{64}$/.test(artifact.digest) ? artifact.digest : null;
    return validated(artifactSchema, {
      id: artifact.id,
      name: artifact.name,
      sizeBytes: artifact.size_in_bytes,
      expired: artifact.expired,
      digest: digest8,
      url: githubUrl + "/actions/runs/" + run2.id + "/artifacts/" + artifact.id
    });
  });
  if (!artifacts.complete) gap("artifact-page-limit", artifactsPath(1));
  const [primaryPath, primaryRef] = (run2.path ?? "").split("@");
  const primaryRevision = validated(oid2, primaryRef);
  const pins = /* @__PURE__ */ new Map();
  const include = (path9, revision2) => {
    if (githubWorkflowPath.test(path9)) pins.set(path9 + "@" + revision2, { path: path9, revision: revision2 });
  };
  if (primaryRevision) include(primaryPath, primaryRevision);
  else gap("workflow-revision-unknown", actionsPath);
  const prefix = repository2.fullName + "/";
  for (const ref2 of [...run2.referencedWorkflows ?? [], ...run2.attempts.flatMap((attempt) => attempt.referencedWorkflows ?? [])]) {
    if (ref2.path.toLowerCase().startsWith(prefix.toLowerCase())) include(ref2.path.slice(prefix.length).split("@")[0], ref2.sha);
  }
  if (pins.size > maxDefinitionsPerSeed) gap("workflow-definition-limit", actionsPath);
  const workflowDefinitions = [];
  for (const [key2, { path: path9, revision: revision2 }] of [...pins].slice(0, maxDefinitionsPerSeed)) {
    const exactPath = repositoryPath + "/contents/" + path9 + "?ref=" + revision2;
    if (!definitions.has(key2)) {
      const value = fields(await read(exactPath, () => reader.readWorkflowDefinition(path9, revision2)));
      definitions.set(key2, value.type === "file" && value.path === path9 ? validated(definitionSchema, {
        path: path9,
        revision: revision2,
        blob: value.sha,
        url: githubUrl + "/blob/" + revision2 + "/" + path9
      }) : null);
    }
    const definition = definitions.get(key2);
    if (definition) workflowDefinitions.push(definition);
    else gap("workflow-definition-unavailable", exactPath);
  }
  return { artifacts: { entries: artifacts.values, complete: artifacts.complete }, workflowDefinitions };
}
async function scanRepository(reader, repository2, query, limits, previous, read, gap, reserveJobs, reserveMetadata, reused, now) {
  const path9 = "/repos/" + repository2.fullName + "/actions/runs";
  const dates = { start: iso(query.start), end: iso(query.end) };
  const inWindow = (run2) => run2.createdAt >= dates.start && run2.createdAt <= dates.end;
  const seedIds = new Set(query.seeds?.filter((seed) => seed.repositoryId === repository2.id).map((seed) => seed.runId));
  const listPath = (page) => path9 + "?" + new URLSearchParams({
    created: dates.start + ".." + dates.end,
    per_page: String(limits.pageSize),
    page: String(page)
  });
  const history = await readPages(
    {
      pageSize: limits.pageSize,
      pages: limits.runPages,
      rows: limits.maxRunsPerRepository,
      key: "workflow_runs"
    },
    (page) => read(listPath(page), () => reader.listRuns(dates.start, dates.end, page, limits.pageSize)),
    (value) => {
      const run2 = projectRun(value, repository2);
      if (run2 && !inWindow(run2) && !seedIds.has(run2.id)) {
        gap("run-outside-window", listPath(1));
        return null;
      }
      return run2;
    }
  );
  if (!history.complete) gap("run-page-limit", listPath(1));
  const byId = new Map(history.values.map((run2) => [run2.id, run2]));
  for (const seedId of seedIds) {
    if (byId.has(seedId)) continue;
    const seedPath = path9 + "/" + seedId;
    const run2 = projectRun(await read(seedPath, () => reader.readRun(seedId)), repository2);
    if (run2?.id === seedId) byId.set(seedId, run2);
    else gap("seed-unavailable", seedPath);
  }
  const selected = [...byId.values()].sort((a, b) => Number(seedIds.has(b.id)) - Number(seedIds.has(a.id)) || b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
  if (selected.length > limits.maxRunsPerRepository) gap("run-limit", listPath(1));
  const runs = [];
  const definitions = /* @__PURE__ */ new Map();
  for (const header of selected.slice(0, limits.maxRunsPerRepository)) {
    const { startedAt: _startedAt, checkSuiteId: _checkSuiteId, ...run2 } = header;
    const attempts = [];
    const firstAttempt = Math.max(1, run2.runAttempt - limits.maxAttemptsPerRun + 1);
    const prior = previous?.runs.find((value) => value.id === run2.id);
    const runPath = path9 + "/" + run2.id;
    if (!inWindow(header)) gap("seed-outside-window", runPath);
    if (firstAttempt > 1) gap("attempt-limit", runPath + "/attempts/" + (firstAttempt - 1));
    const jobIds = /* @__PURE__ */ new Set();
    for (let number = firstAttempt; number <= run2.runAttempt; number++) {
      const attemptPath = runPath + "/attempts/" + number;
      const cached = priorAttempt(prior, run2, number, now(), limits.cacheTtlMs);
      const details = cached ? null : number === run2.runAttempt ? header : projectRun(await read(attemptPath, () => reader.readAttempt(run2.id, number)), repository2);
      if (!cached && (!details || details.id !== run2.id || details.workflowId !== run2.workflowId || details.runAttempt !== number || details.headSha !== run2.headSha)) {
        gap("attempt-unavailable", attemptPath);
        continue;
      }
      const jobPath = (page) => attemptPath + "/jobs?" + new URLSearchParams({ per_page: String(limits.pageSize), page: String(page) });
      const jobPage = cached ? { complete: cached.complete, values: cached.jobs } : await readPages(
        {
          pageSize: limits.pageSize,
          pages: limits.jobPages,
          rows: maxJobsPerAttempt,
          key: "jobs"
        },
        (page) => read(jobPath(page), () => reader.listJobs(run2.id, number, page, limits.pageSize)),
        (value) => projectJob(value, repository2, run2.id, number)
      );
      if (!jobPage.complete) gap("job-page-limit", jobPath(1));
      const unique = jobPage.values.filter((job) => {
        if (jobIds.has(job.id)) return false;
        jobIds.add(job.id);
        return true;
      });
      if (unique.length !== jobPage.values.length) gap("job-identity-conflict", jobPath(1));
      const retained = reserveJobs(unique);
      if (!retained) gap("storage-limit", jobPath(1));
      if (cached && retained) reused();
      const provenance = cached ?? details;
      attempts.push({
        number,
        status: provenance.status,
        conclusion: provenance.conclusion,
        startedAt: provenance.startedAt,
        headSha: provenance.headSha,
        checkSuiteId: provenance.checkSuiteId,
        referencedWorkflows: provenance.referencedWorkflows,
        jobs: retained ? unique : [],
        complete: retained && jobPage.complete && unique.length === jobPage.values.length,
        readAt: cached?.readAt ?? new Date(now()).toISOString(),
        source: cached ? "cache" : "github"
      });
    }
    const collected = { ...run2, attempts };
    const context = query.enrichSeeds && seedIds.has(run2.id) ? await enrichSeed(collected, repository2, reader, limits, read, gap, definitions) : {};
    const report = { ...collected, ...context };
    if (reserveMetadata(report)) runs.push(report);
    else gap("storage-limit", runPath);
  }
  runs.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id);
  return { runs, available: history.available || runs.length > 0 };
}
async function collectHostedActions(input, { invoke: invoke3, now = Date.now } = {}) {
  if (input.previous && Buffer.byteLength(JSON.stringify(input.previous)) > maxSourceBytes) {
    throw new Error("Previous hosted Actions snapshot exceeds the metrics input bound");
  }
  const query = hostedActionsQuerySchema.parse(input);
  const config = { ...defaults, ...query.limits };
  const started = now();
  const transport = createGitHubHostTransport(invoke3);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), config.maxElapsedMs);
  let requests = 0, rateLimited = false, jobBytes = 0, metadataBytes = 0, reusedAttempts = 0;
  const stopReason = () => rateLimited ? "rate-limit" : controller.signal.aborted || now() - started >= config.maxElapsedMs ? "deadline" : requests >= config.maxRequests ? "request-limit" : void 0;
  const control = {
    signal: controller.signal,
    beforeRequest() {
      const reason = stopReason();
      if (reason) throw new ReadLimit(reason);
      requests++;
    },
    exhaustedRateLimit() {
      rateLimited = true;
    }
  };
  const repositories = [];
  try {
    for (const repository2 of query.repositories) {
      const gaps = [];
      const gap = (code, endpoint2) => {
        const nextRead = "GET " + endpoint2;
        if (gaps.length < 200 && !gaps.some((value) => value.code === code && value.nextRead === nextRead)) {
          gaps.push({ code, nextRead });
        }
      };
      const endpoint = "/repos/" + repository2.fullName;
      const read = async (path9, action2) => {
        try {
          return await action2();
        } catch (error) {
          gap(error instanceof ReadLimit ? error.code : rateLimited ? "rate-limit" : controller.signal.aborted ? "deadline" : "provider-unavailable", path9);
        }
      };
      let reader;
      try {
        reader = await transport.openActionsRepository(repository2, control);
      } catch (error) {
        gap(error instanceof ReadLimit ? error.code : rateLimited ? "rate-limit" : controller.signal.aborted ? "deadline" : error instanceof GitHubHostError ? "provider-unavailable" : "repository-identity", endpoint);
        repositories.push({ repository: repository2, runs: [], coverage: { state: "unavailable", gaps } });
        continue;
      }
      const previous = query.previous?.source === "github" ? query.previous.repositories.find((value) => value.repository.id === repository2.id && value.repository.fullName === repository2.fullName) : void 0;
      const { runs, available } = await scanRepository(reader, repository2, query, config, previous, read, gap, (jobs) => {
        const added = Buffer.byteLength(JSON.stringify(jobs));
        if (jobBytes + added > maxJobBytes) return false;
        jobBytes += added;
        return true;
      }, (run2) => {
        const metadata2 = { ...run2, attempts: run2.attempts.map((attempt) => ({ ...attempt, jobs: [] })) };
        const added = Buffer.byteLength(JSON.stringify(metadata2));
        if (metadataBytes + added > maxMetadataBytes) return false;
        metadataBytes += added;
        return true;
      }, () => reusedAttempts++, now);
      repositories.push({ repository: repository2, runs, coverage: { state: available ? gaps.length ? "partial" : "complete" : "unavailable", gaps } });
    }
  } finally {
    clearTimeout(timer);
  }
  const retainedJobBytes = repositories.reduce((total, repository2) => total + repository2.runs.reduce((sum, run2) => sum + run2.attempts.reduce((bytes, attempt) => bytes + Buffer.byteLength(JSON.stringify(attempt.jobs)), 0), 0), 0);
  return {
    schemaVersion: 1,
    source: "github",
    observedAt: new Date(now()).toISOString(),
    window: { start: iso(query.start), end: iso(query.end) },
    repositories,
    overhead: { requests, elapsedMs: Math.max(0, now() - started), reusedAttempts, retainedJobBytes }
  };
}
var maxRepositories, maxRuns, maxJobsPerAttempt, maxArtifactsPerSeed, maxDefinitionsPerSeed, maxHistoryMs, maxJobBytes, maxMetadataBytes, id5, count4, oid2, timestamp5, publicText, repositoryIdentity, windowSchema, stepSchema, jobSchema, referencedWorkflowSchema, attemptSchema, pullSchema, artifactSchema, definitionSchema, runSchema, runHeaderSchema, gapSchema, repositorySchema, hostedActionsSnapshotSchema, limitSchema, hostedActionsQuerySchema, defaults, ReadLimit;
var init_hosted_actions_collector = __esm({
  "src/metrics/hosted-actions-collector.ts"() {
    "use strict";
    init_zod();
    init_github_host_transport();
    init_contract();
    maxRepositories = 8;
    maxRuns = 40;
    maxJobsPerAttempt = 250;
    maxArtifactsPerSeed = 32;
    maxDefinitionsPerSeed = 4;
    maxHistoryMs = 93 * 24 * 60 * 60 * 1e3;
    maxJobBytes = 2 * 1024 * 1024;
    maxMetadataBytes = 4 * 1024 * 1024;
    id5 = external_exports.number().int().positive().max(Number.MAX_SAFE_INTEGER);
    count4 = external_exports.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
    oid2 = external_exports.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
    timestamp5 = external_exports.string().datetime({ offset: true }).refine((value) => Number.isFinite(Date.parse(value)));
    publicText = external_exports.string().min(1).max(512).regex(/^[^\x00-\x1f\x7f]+$/);
    repositoryIdentity = external_exports.object({
      id: id5,
      fullName: external_exports.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/).refine((name) => !/\/(?:\.|\.\.)$/.test(name), "invalid GitHub repository")
    }).strict();
    windowSchema = external_exports.object({ start: timestamp5, end: timestamp5 }).strict().refine(({ start, end }) => {
      const duration3 = Date.parse(end) - Date.parse(start);
      return duration3 > 0 && duration3 <= maxHistoryMs;
    }, "Actions history requires an increasing window of at most 93 days");
    stepSchema = external_exports.object({
      name: publicText,
      number: id5,
      status: publicText,
      conclusion: publicText.nullable(),
      startedAt: timestamp5.nullable(),
      completedAt: timestamp5.nullable()
    }).strict();
    jobSchema = external_exports.object({
      id: id5,
      name: publicText,
      headSha: oid2.nullable(),
      status: publicText,
      conclusion: publicText.nullable(),
      createdAt: timestamp5.nullable(),
      startedAt: timestamp5.nullable(),
      completedAt: timestamp5.nullable(),
      url: publicText,
      labels: external_exports.array(publicText).max(32),
      runnerId: id5.nullable(),
      runnerGroupId: id5.nullable(),
      checkRunId: id5.nullable(),
      steps: external_exports.array(stepSchema).max(128)
    }).strict();
    referencedWorkflowSchema = external_exports.object({ path: publicText, sha: oid2 }).strict();
    attemptSchema = external_exports.object({
      number: id5,
      status: publicText,
      conclusion: publicText.nullable(),
      startedAt: timestamp5.nullable(),
      headSha: oid2,
      checkSuiteId: id5.nullable(),
      jobs: external_exports.array(jobSchema).max(maxJobsPerAttempt),
      complete: external_exports.boolean(),
      readAt: timestamp5,
      source: external_exports.enum(["github", "cache"]).optional(),
      referencedWorkflows: external_exports.array(referencedWorkflowSchema).max(32).optional()
    }).strict();
    pullSchema = external_exports.object({
      number: id5,
      headSha: oid2.nullable(),
      headRef: publicText.nullable(),
      headRepositoryId: id5.nullable(),
      baseSha: oid2.nullable(),
      baseRef: publicText.nullable(),
      baseRepositoryId: id5.nullable()
    }).strict();
    artifactSchema = external_exports.object({
      id: id5,
      name: publicText,
      sizeBytes: count4,
      expired: external_exports.boolean(),
      digest: external_exports.string().regex(/^sha256:[a-f0-9]{64}$/).nullable(),
      url: publicText
    }).strict();
    definitionSchema = external_exports.object({
      path: external_exports.string().regex(githubWorkflowPath),
      revision: oid2,
      blob: oid2,
      url: publicText
    }).strict();
    runSchema = external_exports.object({
      id: id5,
      workflowId: id5,
      path: publicText.nullable(),
      event: publicText,
      headSha: oid2,
      headBranch: publicText.nullable(),
      headRepositoryId: id5.nullable(),
      createdAt: timestamp5,
      updatedAt: timestamp5,
      status: publicText,
      conclusion: publicText.nullable(),
      runAttempt: id5,
      url: publicText,
      pullRequests: external_exports.array(pullSchema).max(32),
      referencedWorkflows: external_exports.array(referencedWorkflowSchema).max(32).optional(),
      attempts: external_exports.array(attemptSchema).max(10),
      artifacts: external_exports.object({ complete: external_exports.boolean(), entries: external_exports.array(artifactSchema).max(maxArtifactsPerSeed) }).strict().optional(),
      workflowDefinitions: external_exports.array(definitionSchema).max(maxDefinitionsPerSeed).optional()
    }).strict();
    runHeaderSchema = runSchema.omit({ attempts: true, artifacts: true, workflowDefinitions: true }).extend({ startedAt: timestamp5.nullable(), checkSuiteId: id5.nullable() });
    gapSchema = external_exports.object({ code: publicText, nextRead: publicText }).strict();
    repositorySchema = external_exports.object({
      repository: repositoryIdentity,
      runs: external_exports.array(runSchema).max(maxRuns),
      coverage: external_exports.object({ state: external_exports.enum(["complete", "partial", "unavailable"]), gaps: external_exports.array(gapSchema).max(200) }).strict()
    }).strict();
    hostedActionsSnapshotSchema = external_exports.object({
      schemaVersion: external_exports.literal(1),
      source: external_exports.enum(["github", "fixture", "operator"]),
      observedAt: timestamp5,
      window: windowSchema,
      repositories: external_exports.array(repositorySchema).max(maxRepositories),
      overhead: external_exports.object({ requests: count4, elapsedMs: count4, reusedAttempts: count4, retainedJobBytes: count4.optional() }).strict()
    }).strict();
    limitSchema = external_exports.object({
      pageSize: id5.max(100),
      runPages: id5.max(10),
      jobPages: id5.max(10),
      maxRunsPerRepository: id5.max(maxRuns),
      maxAttemptsPerRun: id5.max(10),
      maxRequests: id5.max(128),
      maxElapsedMs: id5.max(6e4),
      cacheTtlMs: count4.max(36e5)
    }).strict();
    hostedActionsQuerySchema = external_exports.object({
      repositories: external_exports.array(repositoryIdentity).min(1).max(maxRepositories),
      start: timestamp5,
      end: timestamp5,
      limits: limitSchema.partial().optional(),
      seeds: external_exports.array(external_exports.object({ repositoryId: id5, runId: id5 }).strict()).max(32).optional(),
      enrichSeeds: external_exports.boolean().optional(),
      previous: hostedActionsSnapshotSchema.optional()
    }).strict().superRefine((query, ctx) => {
      if (!windowSchema.safeParse({ start: query.start, end: query.end }).success) {
        ctx.addIssue({ code: "custom", message: "Actions history requires an increasing window of at most 93 days" });
      }
      const ids = new Set(query.repositories.map((repository2) => repository2.id));
      const names = new Set(query.repositories.map((repository2) => repository2.fullName.toLowerCase()));
      if (ids.size !== query.repositories.length || names.size !== query.repositories.length) {
        ctx.addIssue({ code: "custom", message: "Selected GitHub repository identities must be unique" });
      }
      if (query.seeds?.some((seed) => !ids.has(seed.repositoryId))) {
        ctx.addIssue({ code: "custom", message: "Every seed run must belong to a selected GitHub repository" });
      }
    });
    defaults = {
      pageSize: 25,
      runPages: 2,
      jobPages: 2,
      maxRunsPerRepository: 12,
      maxAttemptsPerRun: 3,
      maxRequests: 64,
      maxElapsedMs: 3e4,
      cacheTtlMs: 12e4
    };
    ReadLimit = class extends Error {
      constructor(code) {
        super(code);
        this.code = code;
      }
    };
  }
});

// src/metrics/hosted-actions-proposal.ts
var hosted_actions_proposal_exports = {};
__export(hosted_actions_proposal_exports, {
  createHostedProposal: () => createHostedProposal,
  hostedProposalFreshnessMs: () => hostedProposalFreshnessMs
});
import { createHash as createHash14 } from "node:crypto";
function digest7(value) {
  const json = JSON.stringify(value, (_, entry2) => {
    if (entry2 === null || typeof entry2 !== "object" || Array.isArray(entry2)) return entry2;
    const fields2 = Object.entries(entry2);
    fields2.sort(([left], [right]) => left < right ? -1 : Number(left > right));
    return Object.fromEntries(fields2);
  });
  return createHash14("sha256").update(json).digest("hex");
}
function readPriorReceipt(previous) {
  const result = priorReceiptSchema.safeParse(previous);
  if (!result.success) throw new Error("The prior hosted Actions proposal receipt is malformed");
  const { receiptDigest, ...content } = result.data;
  if (digest7(content) !== receiptDigest) {
    throw new Error("The prior hosted Actions proposal receipt does not match its content digest");
  }
  return result.data;
}
function createHostedProposal(report, request, previous, now = /* @__PURE__ */ new Date()) {
  const { source: source2, observedAt } = reportHeader.parse(report);
  const observedMs = Date.parse(observedAt);
  const currentMs = now.getTime();
  if (!Number.isFinite(currentMs)) throw new Error("The proposal clock is invalid");
  if (observedMs > currentMs) throw new Error("Hosted Actions evidence is dated in the future");
  if (currentMs - observedMs > hostedProposalFreshnessMs) {
    throw new Error("Hosted Actions evidence is stale; refresh the report before recording the proposal");
  }
  const input = hostedProposalRequestSchema.parse(request);
  if (!Array.isArray(report.findings)) throw new Error("Hosted Actions report is missing its findings");
  const matches = report.findings.filter((finding3) => finding3?.id === input.findingId);
  if (matches.length !== 1) throw new Error("Select one unambiguous hosted Actions finding");
  const finding2 = selectedFinding.parse(matches[0]);
  if (input.scope.repository.toLowerCase() !== finding2.repository.toLowerCase()) {
    throw new Error("The proposal repository must match the discovery finding");
  }
  const { estimate } = input;
  if (estimate.expectedRunnerMs !== null && (finding2.recoverableRunnerMs === null || estimate.expectedRunnerMs > finding2.recoverableRunnerMs)) {
    throw new Error("Estimated savings exceed the finding's recoverable runner execution bound");
  }
  const scope = { repository: finding2.repository, files: [...new Set(input.scope.files)].sort() };
  const candidatePolicy = {
    ...input.candidatePolicy,
    requiredChecks: [...new Set(input.candidatePolicy.requiredChecks)].sort()
  };
  const retainedSafeguards = [.../* @__PURE__ */ new Set([...finding2.safeguards, ...input.safeguards])];
  const proposalId = "hosted-actions-proposal:" + digest7([finding2.repository.toLowerCase(), finding2.id]);
  const evidenceDigest = digest7({ source: source2, ...finding2 });
  const validation = input.validation;
  let disposition = input.disposition ?? null;
  if (previous !== void 0) {
    const prior = readPriorReceipt(previous);
    if (prior.proposalId !== proposalId || prior.findingId !== finding2.id) {
      throw new Error("The prior proposal receipt belongs to a different finding");
    }
    if (Date.parse(prior.observedAt) > observedMs) {
      throw new Error("The proposal report predates its prior receipt; refresh the evidence");
    }
    if (digest7(prior.scope) !== digest7(scope)) {
      throw new Error("The proposal scope changed; submit a new proposal for explicit approval");
    }
    if (digest7(prior.candidatePolicy) !== digest7(candidatePolicy)) {
      throw new Error("The candidate policy changed; submit a new proposal for explicit approval");
    }
    const sameBasis = prior.evidenceDigest === evidenceDigest && digest7([prior.estimate, prior.safeguards, prior.validation]) === digest7([estimate, retainedSafeguards, validation]);
    if (!disposition && (sameBasis || prior.disposition?.decision !== "accept")) {
      disposition = prior.disposition;
    }
  }
  const content = {
    schema_version: 1,
    proposalId,
    findingId: finding2.id,
    classification: finding2.classification,
    source: source2,
    observedAt,
    discoveryTask: "CAP-PERF-DISC",
    targetTask: "CAP-PERF-RECON",
    scope,
    estimate,
    candidatePolicy,
    safeguards: retainedSafeguards,
    validation,
    recoverableRunnerMs: finding2.recoverableRunnerMs,
    evidence: finding2.evidence,
    evidenceDigest,
    disposition,
    approvalRequired: true
  };
  return { ...content, receiptDigest: digest7(content) };
}
var hostedProposalFreshnessMs, statement, repository, timestamp6, source, milliseconds2, sha2564, policyRevision, maximumSafeguardsPerInput, safeguards, evidence, exactFile, hostedProposalRequestSchema, priorReceiptSchema, reportHeader, selectedFinding;
var init_hosted_actions_proposal = __esm({
  "src/metrics/hosted-actions-proposal.ts"() {
    "use strict";
    init_zod();
    hostedProposalFreshnessMs = 24 * 60 * 60 * 1e3;
    statement = external_exports.string().trim().min(1).max(2e3);
    repository = external_exports.string().regex(/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/);
    timestamp6 = external_exports.string().datetime({ offset: true }).refine((value) => Number.isFinite(Date.parse(value)));
    source = external_exports.enum(["github", "fixture", "operator"]);
    milliseconds2 = external_exports.number().int().min(0).max(Number.MAX_SAFE_INTEGER).nullable();
    sha2564 = external_exports.string().regex(/^[a-f0-9]{64}$/);
    policyRevision = external_exports.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/).refine((revision2) => /[1-9a-f]/.test(revision2), "Select the exact policy revision");
    maximumSafeguardsPerInput = 100;
    safeguards = external_exports.array(statement).max(maximumSafeguardsPerInput);
    evidence = external_exports.array(external_exports.record(external_exports.unknown())).min(1).max(1e3);
    exactFile = external_exports.string().min(1).max(512).refine(
      (file) => file === file.trim() && !/[\x00-\x1f\x7f\\:*?\[\]]/.test(file) && file.split("/").every((segment) => segment && segment !== "." && segment !== ".."),
      { message: "Scope requires exact repository-relative file paths" }
    );
    hostedProposalRequestSchema = external_exports.object({
      findingId: statement,
      scope: external_exports.object({
        repository,
        files: external_exports.array(exactFile).min(1).max(100)
      }).strict(),
      estimate: external_exports.object({
        expectedRunnerMs: milliseconds2,
        basis: statement
      }).strict(),
      candidatePolicy: external_exports.object({
        ref: statement,
        revision: policyRevision,
        requiredChecks: external_exports.array(statement).max(100),
        approvalRequirement: statement
      }).strict(),
      safeguards,
      validation: external_exports.object({
        before: statement,
        after: statement,
        nextMeasurement: statement
      }).strict(),
      disposition: external_exports.object({
        decision: external_exports.enum(["accept", "deny", "defer"]),
        comment: statement
      }).strict().optional()
    }).strict();
    priorReceiptSchema = hostedProposalRequestSchema.extend({
      schema_version: external_exports.literal(1),
      proposalId: external_exports.string().regex(/^hosted-actions-proposal:[a-f0-9]{64}$/),
      classification: statement,
      source,
      observedAt: timestamp6,
      discoveryTask: external_exports.literal("CAP-PERF-DISC"),
      targetTask: external_exports.literal("CAP-PERF-RECON"),
      recoverableRunnerMs: milliseconds2,
      evidence,
      evidenceDigest: sha2564,
      receiptDigest: sha2564,
      disposition: hostedProposalRequestSchema.shape.disposition.unwrap().nullable(),
      approvalRequired: external_exports.literal(true),
      safeguards: external_exports.array(statement).max(maximumSafeguardsPerInput * 2)
    });
    reportHeader = external_exports.object({ source, observedAt: timestamp6 });
    selectedFinding = external_exports.object({
      id: statement,
      classification: statement,
      disposition: external_exports.literal("candidate", { errorMap: () => ({ message: "A proposal requires a discovery candidate" }) }),
      repository,
      evidence,
      recoverableRunnerMs: milliseconds2,
      safeguards: safeguards.default([])
    });
  }
});

// src/metrics/history.ts
init_contract();
import { createHash as createHash3 } from "node:crypto";

// src/metrics/history-checkpoint.ts
init_zod();
init_authority();
init_aggregate();
init_contract();
import { createHash as createHash2, randomUUID } from "node:crypto";
import { link as link2, lstat, mkdir as mkdir2, open as open2, opendir, realpath, unlink as unlink2 } from "node:fs/promises";
import path2 from "node:path";

// src/metrics/history-measurements.ts
init_zod();
init_accounting();
init_contract();
init_summaries();
var maxNamedPhases = 16;
var maxUsageGroups = 8;
var count2 = external_exports.number().int().min(0).max(maxObservations);
var maximum = Number.MAX_SAFE_INTEGER;
var id2 = external_exports.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+#-]{0,179}$/);
var timingTotal = external_exports.object({
  samples: count2,
  total: external_exports.number().finite().min(0).max(maximum).nullable(),
  overflow: external_exports.boolean()
}).strict();
var timingRow = external_exports.object({
  activity: external_exports.enum(activities),
  observations: count2,
  elapsedMs: timingTotal,
  processMs: timingTotal
}).strict();
var phaseRow = timingRow.extend({ phase: id2 }).strict();
var tokenTotal = external_exports.object({
  tokens: external_exports.number().int().min(0).max(maximum).nullable(),
  observed: count2,
  missing: count2,
  overflow: external_exports.boolean()
}).strict();
var usageFields = ["input", "output", "cachedInput", "cacheWrite", "reasoningOutput"];
var usageRow = external_exports.object({
  provider: id2,
  model: id2.nullable(),
  observations: count2,
  tokens: external_exports.object({
    input: tokenTotal,
    output: tokenTotal,
    cachedInput: tokenTotal,
    cacheWrite: tokenTotal,
    reasoningOutput: tokenTotal
  }).strict()
}).strict();
var historyMeasurementsSchema = external_exports.object({
  scopeCount: external_exports.literal(1),
  processMs: timingTotal,
  activities: external_exports.array(timingRow).max(activities.length),
  phases: external_exports.array(phaseRow).max(maxNamedPhases),
  usage: external_exports.array(usageRow).max(maxUsageGroups),
  omittedPhaseGroups: count2,
  omittedUsageGroups: count2,
  omittedUsageObservations: count2
}).strict();
var emptyTime = () => ({ samples: 0, total: null, overflow: false });
var emptyTokens = () => ({ tokens: null, observed: 0, missing: 0, overflow: false });
function addTime(sum, next) {
  sum.samples += next.samples;
  if (sum.overflow || next.overflow || (sum.total ?? 0) + (next.total ?? 0) > maximum) {
    sum.overflow = true;
    sum.total = null;
  } else if (next.total !== null) {
    sum.total = (sum.total ?? 0) + next.total;
  }
}
function sampleTime(sum, time2) {
  if (time2 == null) return;
  addTime(sum, { samples: 1, total: time2, overflow: false });
}
function addTimingRow(target, key2, next) {
  const row = target.get(key2) ?? { ...next, observations: 0, elapsedMs: emptyTime(), processMs: emptyTime() };
  row.observations += next.observations;
  addTime(row.elapsedMs, next.elapsedMs);
  addTime(row.processMs, next.processMs);
  target.set(key2, row);
}
function newHistoryMeasurements() {
  return {
    scopeCount: 0,
    processMs: emptyTime(),
    activities: /* @__PURE__ */ new Map(),
    phases: /* @__PURE__ */ new Map(),
    usage: /* @__PURE__ */ new Map(),
    omittedPhaseGroups: 0,
    omittedUsageGroups: 0,
    omittedUsageObservations: 0
  };
}
function addHistoryMeasurements(sum, next) {
  sum.scopeCount += next.scopeCount;
  addTime(sum.processMs, next.processMs);
  sum.omittedPhaseGroups += next.omittedPhaseGroups;
  sum.omittedUsageGroups += next.omittedUsageGroups;
  sum.omittedUsageObservations += next.omittedUsageObservations;
  for (const row of next.activities) addTimingRow(sum.activities, row.activity, row);
  for (const row of next.phases) addTimingRow(sum.phases, JSON.stringify([row.activity, row.phase]), row);
  for (const row of next.usage) {
    const key2 = JSON.stringify([row.provider, row.model]);
    const prior = sum.usage.get(key2) ?? {
      provider: row.provider,
      model: row.model,
      observations: 0,
      tokens: {
        input: emptyTokens(),
        output: emptyTokens(),
        cachedInput: emptyTokens(),
        cacheWrite: emptyTokens(),
        reasoningOutput: emptyTokens()
      }
    };
    prior.observations += row.observations;
    for (const field of usageFields) {
      const sample = row.tokens[field], total = prior.tokens[field];
      total.observed += sample.observed;
      total.missing += sample.missing;
      const combined = (total.tokens ?? 0) + (sample.tokens ?? 0);
      total.overflow ||= sample.overflow || !Number.isSafeInteger(combined);
      if (total.overflow) total.tokens = null;
      else if (sample.tokens !== null) total.tokens = combined;
    }
    sum.usage.set(key2, prior);
  }
}
function historyMeasurementReport(sum) {
  const { activities: activityRows, phases: phases2, usage: usage2, ...totals } = sum;
  return {
    timeBasis: "cumulative-per-source-scope",
    activeWallMs: null,
    overlapMs: null,
    ...totals,
    activities: activities.flatMap((activity) => {
      const row = activityRows.get(activity);
      return row ? [row] : [];
    }),
    phases: [...phases2.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value),
    usage: [...usage2.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, value]) => value)
  };
}
function measureHistoryScope(observations) {
  const spans = observations.filter((item) => item.kind === "span");
  const messages = observations.filter((item) => item.kind === "usage");
  const accounted = accountSpans(spans, () => {
  });
  const activity = /* @__PURE__ */ new Map();
  const phases2 = /* @__PURE__ */ new Map();
  let wallObservations = 0, elapsedObservations = 0, retries = 0;
  for (const { span: span2, interval: interval2, elapsed: elapsed2, key: key2 } of accounted.timed) {
    if (interval2) wallObservations++;
    if (elapsed2 !== void 0) elapsedObservations++;
    if (span2.retry) retries++;
    const process2 = accounted.processBySpan.get(key2);
    const measurements2 = { activity: span2.activity, observations: 1, elapsedMs: emptyTime(), processMs: emptyTime() };
    sampleTime(measurements2.elapsedMs, elapsed2);
    sampleTime(measurements2.processMs, process2);
    if (span2.timingRole !== "envelope") addTimingRow(activity, span2.activity, measurements2);
    if (span2.phase) {
      const grouped = JSON.stringify([span2.activity, span2.phase]);
      addTimingRow(phases2, grouped, { ...measurements2, phase: span2.phase });
    }
  }
  const processMs = emptyTime();
  sampleTime(processMs, accounted.processMs);
  const rankedPhases = [...phases2.entries()].sort(([ak, a], [bk, b]) => (b.elapsedMs.total ?? -1) - (a.elapsedMs.total ?? -1) || b.observations - a.observations || ak.localeCompare(bk));
  const rankedUsage = usageSummary(messages).sort((a, b) => b.observations - a.observations || a.provider.localeCompare(b.provider) || (a.model ?? "").localeCompare(b.model ?? ""));
  const measurements = {
    scopeCount: 1,
    processMs,
    activities: activities.flatMap((name) => {
      const row = activity.get(name);
      return row ? [row] : [];
    }),
    phases: rankedPhases.slice(0, maxNamedPhases).map(([, row]) => row),
    usage: rankedUsage.slice(0, maxUsageGroups).map((row) => ({
      provider: row.provider,
      model: row.model,
      observations: row.observations,
      tokens: {
        input: row.tokens.input,
        output: row.tokens.output,
        cachedInput: row.tokens.cachedInput,
        cacheWrite: row.tokens.cacheWrite,
        reasoningOutput: row.tokens.reasoningOutput
      }
    })),
    omittedPhaseGroups: Math.max(0, rankedPhases.length - maxNamedPhases),
    omittedUsageGroups: Math.max(0, rankedUsage.length - maxUsageGroups),
    omittedUsageObservations: rankedUsage.slice(maxUsageGroups).reduce((total, row) => total + row.observations, 0)
  };
  return { measurements, wallObservations, elapsedObservations, retries };
}

// src/metrics/input.ts
init_zod();
init_contract();
import { constants } from "node:fs";
import { open } from "node:fs/promises";
async function readMetricsInput(path9, limit = maxSourceBytes, preserveBom = false) {
  const file = await open(path9, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const metadata2 = await file.stat();
    if (!metadata2.isFile() || metadata2.size > limit) throw new Error("metrics input must be a bounded regular file");
    const buffer = Buffer.allocUnsafe(metadata2.size + 1);
    let position = 0;
    while (position < buffer.length) {
      const { bytesRead } = await file.read(buffer, position, buffer.length - position);
      if (!bytesRead) break;
      position += bytesRead;
    }
    if (position !== metadata2.size) throw new Error("metrics input changed size while being read");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: preserveBom }).decode(buffer.subarray(0, position));
  } finally {
    await file.close();
  }
}
var inputDiagnostic = external_exports.object({
  code: external_exports.enum(["producer-diagnostic", "invalid-observation", "producer-identity-conflict"]),
  count: external_exports.number().int().positive().max(Number.MAX_SAFE_INTEGER)
}).strict();
function readBundle(text2) {
  const input = JSON.parse(text2);
  const bundle = input && typeof input === "object" && "observations" in input ? input : null;
  const observations = bundle?.observations ?? (Array.isArray(input) ? input : [input]);
  if (bundle && (!("schemaVersion" in bundle) || bundle.schemaVersion !== 1)) throw new Error("unsupported metrics bundle version");
  if (!Array.isArray(observations) || observations.length > maxObservations) throw new Error("invalid metrics observation list");
  const notes = bundle && "diagnostics" in bundle ? bundle.diagnostics : [];
  return { observations, diagnostics: external_exports.array(inputDiagnostic).max(3).parse(notes) };
}
function combineInputDiagnostics(notes) {
  const counts = /* @__PURE__ */ new Map();
  for (const { code, count: count5 } of notes) {
    counts.set(code, Math.min(Number.MAX_SAFE_INTEGER, (counts.get(code) ?? 0) + count5));
  }
  return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([code, count5]) => ({ code, count: count5 }));
}
async function readBundles(paths) {
  if (!paths.length || paths.length > 16) throw new Error("select between one and sixteen input files");
  const observations = [];
  const diagnostics = [];
  let remaining = maxSourceBytes, invalidRecords = 0, scanned = 0;
  for (const path9 of paths) {
    const source2 = await readMetricsInput(path9, remaining, true);
    remaining -= Buffer.byteLength(source2);
    const next = readBundle(source2.replace(/^\uFEFF/, ""));
    scanned += next.observations.length;
    if (scanned > maxObservations) throw new Error("combined observation limit exceeded");
    for (const value of next.observations) {
      const record4 = observationSchema.safeParse(value);
      if (record4.success) observations.push(record4.data);
      else invalidRecords++;
    }
    diagnostics.push(...next.diagnostics);
  }
  if (invalidRecords) diagnostics.push({ code: "invalid-observation", count: invalidRecords });
  return { observations, diagnostics: combineInputDiagnostics(diagnostics) };
}

// src/metrics/history-checkpoint.ts
var bucket = "metrics-history-projections-v1";
var directoryName = "history-v1";
var maxCheckpointBytes = 32 * 1024;
var id3 = external_exports.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+#-]{0,179}$/);
var sequence = external_exports.number().int().positive().safe();
var count3 = external_exports.number().int().min(0).max(maxObservations);
var timestamp2 = external_exports.string().datetime({ offset: true }).refine((value) => Number.isFinite(Date.parse(value))).transform((value) => new Date(value).toISOString());
var sha256 = external_exports.string().regex(/^[a-f0-9]{64}$/);
var metadataSchema = external_exports.object({
  reference: metricsReference,
  sourceId: id3,
  generation: sequence,
  observedAt: timestamp2.optional(),
  evidenceId: id3,
  captainIntentId: external_exports.string().regex(/^intent-[A-Za-z0-9][A-Za-z0-9-]{0,100}$/).optional()
}).strict();
var coverageSchema = external_exports.object({
  inputObservations: count3,
  observations: count3,
  wallObservations: count3,
  elapsedObservations: count3,
  retries: count3,
  duplicateObservations: count3,
  conflictingIdentities: count3,
  invalidObservations: count3,
  portableTaskClaims: count3
}).strict();
var checkpointSchema = metadataSchema.extend({
  schemaVersion: external_exports.literal(1),
  coverage: coverageSchema,
  measurements: historyMeasurementsSchema.optional()
}).strict().refine(({ coverage }) => {
  const {
    inputObservations,
    observations,
    wallObservations,
    elapsedObservations,
    retries,
    duplicateObservations,
    conflictingIdentities,
    invalidObservations,
    portableTaskClaims
  } = coverage;
  return wallObservations <= elapsedObservations && elapsedObservations <= observations && retries <= observations && observations + duplicateObservations + 2 * conflictingIdentities + invalidObservations + portableTaskClaims <= inputObservations;
}, "History checkpoint coverage is inconsistent.");
var markerSchema = metadataSchema.extend({
  schemaVersion: external_exports.literal(1),
  projectionId: sha256
}).strict();
function digest(value) {
  return createHash2("sha256").update(JSON.stringify(value)).digest("hex");
}
function storageError(error, code) {
  return Boolean(error && typeof error === "object" && "code" in error && error.code === code);
}
function scopeOf(snapshot) {
  const { repository: repository2, taskId, runId } = snapshot.reference;
  return "projectionId" in snapshot ? digest(["signed-run", repository2, taskId ?? null, runId, snapshot.sourceId]) : digest(["source", attemptKey(snapshot.reference), snapshot.sourceId]);
}
function buildHistoryCheckpoint(input, metadata2) {
  if (input.length > maxObservations) throw new Error("History source observation limit exceeded.");
  const bound = metadataSchema.parse(metadata2);
  const expected = attemptKey(bound.reference);
  const coverage = {
    inputObservations: input.length,
    observations: 0,
    wallObservations: 0,
    elapsedObservations: 0,
    retries: 0,
    duplicateObservations: 0,
    conflictingIdentities: 0,
    invalidObservations: 0,
    portableTaskClaims: 0
  };
  const selected = [];
  for (const item of input) {
    const parsed = observationSchema.safeParse(item);
    if (!parsed.success) {
      coverage.invalidObservations++;
      continue;
    }
    if (attemptKey(parsed.data.reference) !== expected) throw new Error("History source contains another workload scope.");
    if (parsed.data.kind === "task") coverage.portableTaskClaims++;
    else selected.push(parsed.data);
  }
  const normalized = normalizeObservations(selected, () => {
  });
  coverage.observations = normalized.observations.length;
  coverage.duplicateObservations = normalized.duplicates;
  coverage.conflictingIdentities = normalized.conflictedIdentities;
  const { measurements, ...timingCoverage } = measureHistoryScope(normalized.observations);
  return { schemaVersion: 1, ...bound, coverage: { ...coverage, ...timingCoverage }, measurements };
}
function versionName(generation) {
  return String(generation).padStart(16, "0") + ".json";
}
async function safeDirectory(directory) {
  const metadata2 = await lstat(directory);
  const canonical = await realpath(directory);
  if (!metadata2.isDirectory() || metadata2.isSymbolicLink() || path2.relative(directory, canonical) !== "") {
    throw new Error("History storage must use real directories.");
  }
}
async function ensureDirectory(directory) {
  await mkdir2(directory, { recursive: true, mode: 448 });
  await safeDirectory(directory);
}
async function syncDirectory(directory) {
  if (process.platform === "win32") return;
  const handle = await open2(directory, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}
async function publishSnapshot(directory, snapshot) {
  const root = path2.join(path2.resolve(directory), directoryName);
  await ensureDirectory(root);
  const scope = path2.join(root, scopeOf(snapshot));
  await ensureDirectory(scope);
  const target = path2.join(scope, versionName(snapshot.generation));
  const staged = path2.join(scope, "pending-" + randomUUID() + ".tmp");
  const payload = JSON.stringify(snapshot) + "\n";
  if (Buffer.byteLength(payload, "utf8") > maxCheckpointBytes) throw new Error("History checkpoint exceeds its byte bound.");
  const handle = await open2(staged, "wx", 384);
  try {
    try {
      await handle.writeFile(payload, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link2(staged, target);
      await syncDirectory(scope);
      await syncDirectory(root);
      return { status: "created", path: target };
    } catch (error) {
      if (!storageError(error, "EEXIST")) throw error;
      if ((await lstat(target)).isSymbolicLink() || await readMetricsInput(target, maxCheckpointBytes) !== payload) {
        throw new Error("History checkpoint conflicts with an existing generation.");
      }
      return { status: "replayed", path: target };
    }
  } finally {
    await unlink2(staged);
  }
}
async function writeHistoryCheckpoint(directory, checkpoint) {
  return publishSnapshot(directory, checkpointSchema.parse(checkpoint));
}
function exactHistoryBoundary(value) {
  return value.kind === "task" && value.producer.name === "captain" && value.confidence === "exact" && value.evidence.authority === "captain";
}
function projectionForRun(marker, authenticated) {
  const { repository: repository2, taskId, runId } = marker.reference;
  if (!taskId || authenticated.length < 1 || authenticated.length > 16) {
    throw new Error("History task projection requires a known task and one to sixteen exact Captain boundaries.");
  }
  const boundaries = /* @__PURE__ */ new Map();
  const offered = authenticated.map((value) => observationSchema.parse(value));
  for (const value of offered) {
    if (!exactHistoryBoundary(value) || value.reference.repository !== repository2 || value.reference.taskId !== taskId || value.reference.runId !== runId) {
      throw new Error("History task projection contains an unverified or mismatched boundary.");
    }
    if ((value.outcome === "accepted" || value.outcome === "cancelled") && (value.reference.revision !== marker.reference.revision || value.reference.attemptId !== marker.reference.attemptId)) {
      throw new Error("History task projection does not match the terminal revision.");
    }
    const key2 = observationKey(value);
    const prior = boundaries.get(key2);
    if (prior && JSON.stringify(prior) !== JSON.stringify(value)) {
      throw new Error("History task projection contains conflicting exact boundaries.");
    }
    boundaries.set(key2, value);
  }
  return [...boundaries.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([, boundary]) => boundary);
}
async function readHistoryTaskMarker(authorityRoot, marker) {
  const payload = await readAuthorizedReadOnly(
    authorityRoot,
    bucket,
    marker.projectionId,
    (file, kind) => readMetricsInput(file, kind === "key" ? 256 : 65536)
  );
  if (payload.schemaVersion !== 1 || payload.markerDigest !== digest(marker)) {
    throw new Error("History task projection does not match its persisted scope and generation.");
  }
  return projectionForRun(marker, payload.boundaries);
}
async function readLatest(scope, scopeId) {
  const directory = await opendir(scope);
  let latest;
  let versions = 0;
  for await (const entry2 of directory) {
    if (!/^\d{16}\.json$/.test(entry2.name)) continue;
    versions++;
    if (!latest || entry2.name > latest) latest = entry2.name;
  }
  if (!latest) return { superseded: 0 };
  const superseded = versions - 1;
  try {
    const target = path2.join(scope, latest);
    if ((await lstat(target)).isSymbolicLink()) throw new Error("History snapshots must be regular files.");
    const payload = JSON.parse(await readMetricsInput(target, maxCheckpointBytes));
    const snapshot = external_exports.union([checkpointSchema, markerSchema]).parse(payload);
    if (scopeOf(snapshot) !== scopeId || versionName(snapshot.generation) !== latest) {
      throw new Error("History snapshot does not match its storage scope.");
    }
    return { snapshot, superseded };
  } catch {
    return { superseded, issue: "unreadable-latest-snapshot" };
  }
}
async function* readHistorySnapshots(directory) {
  const root = path2.join(path2.resolve(directory), directoryName);
  try {
    await safeDirectory(root);
  } catch (error) {
    if (storageError(error, "ENOENT")) return;
    throw error;
  }
  const dir = await opendir(root);
  for await (const entry2 of dir) {
    if (!/^[a-f0-9]{64}$/.test(entry2.name)) continue;
    if (!entry2.isDirectory() || entry2.isSymbolicLink()) {
      yield { superseded: 0, issue: "invalid-history-scope" };
      continue;
    }
    try {
      yield await readLatest(path2.join(root, entry2.name), entry2.name);
    } catch {
      yield { superseded: 0, issue: "unreadable-latest-snapshot" };
    }
  }
}

// src/metrics/history.ts
init_intervals();
function taskKey(reference) {
  return reference.taskId ? JSON.stringify([reference.repository, reference.taskId]) : void 0;
}
function runAttemptKey(reference) {
  return JSON.stringify([reference.repository, reference.taskId, reference.runId, reference.attemptId]);
}
function addReference(tasks, reference) {
  const key2 = taskKey(reference);
  if (!key2) return void 0;
  const task2 = tasks.get(key2) ?? {
    repository: reference.repository,
    attempts: /* @__PURE__ */ new Set(),
    milestones: /* @__PURE__ */ new Set(),
    milestonesByRevision: /* @__PURE__ */ new Map(),
    boundaries: /* @__PURE__ */ new Map(),
    measurements: newHistoryMeasurements()
  };
  task2.attempts.add(runAttemptKey(reference));
  if (reference.milestone) {
    task2.milestones.add(reference.milestone);
    const scope = attemptKey(reference);
    const milestones = task2.milestonesByRevision.get(scope) ?? /* @__PURE__ */ new Set();
    milestones.add(reference.milestone);
    task2.milestonesByRevision.set(scope, milestones);
  }
  tasks.set(key2, task2);
  return key2;
}
function firstKnown(values) {
  return [...values].sort((a, b) => {
    const time2 = (a.timestamp ?? "\uFFFF").localeCompare(b.timestamp ?? "\uFFFF");
    return time2 || observationKey(a).localeCompare(observationKey(b));
  })[0];
}
function summarizeTask(task2, issue) {
  const boundaries = [...task2.boundaries.values()].filter((value) => value !== null);
  const start = firstKnown(boundaries.filter((value) => value.outcome === "approved-start"));
  const accepted = firstKnown(boundaries.filter((value) => value.outcome === "accepted"));
  const cancelled = firstKnown(boundaries.filter((value) => value.outcome === "cancelled"));
  const terminal = accepted ?? cancelled;
  const outcome = accepted ? "accepted" : cancelled ? "cancelled" : boundaries.length ? "unfinished" : "unverified";
  let leadTimeMs;
  if (start?.timestamp && accepted?.timestamp) {
    const elapsed2 = Date.parse(accepted.timestamp) - Date.parse(start.timestamp);
    if (elapsed2 >= 0) leadTimeMs = elapsed2;
    else issue("reversed-task-boundaries");
  }
  const boundMilestones = terminal && task2.milestonesByRevision.get(attemptKey(terminal.reference));
  const knownMilestones = boundMilestones?.size ? boundMilestones : task2.milestones;
  const trustedMilestone = terminal?.reference.milestone ?? (!terminal ? start?.reference.milestone : void 0);
  const milestone = trustedMilestone ?? (knownMilestones.size === 1 ? [...knownMilestones][0] : "unknown");
  if (!trustedMilestone && knownMilestones.size > 1) issue("conflicting-milestone");
  return {
    repository: task2.repository,
    milestone,
    outcome,
    leadTimeMs,
    approvedStartDayUtc: start?.timestamp?.slice(0, 10) ?? "unknown",
    terminalDayUtc: terminal?.timestamp?.slice(0, 10) ?? "unknown"
  };
}
function emptyCounts() {
  return { population: 0, accepted: 0, cancelled: 0, unfinished: 0, unverified: 0 };
}
function sourceKey(reference, sourceId) {
  return JSON.stringify([attemptKey(reference), sourceId]);
}
function fingerprint(value) {
  const encoded = JSON.stringify(value, (_key, part) => {
    if (!part || typeof part !== "object" || Array.isArray(part)) return part;
    return Object.fromEntries(Object.entries(part).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
  });
  return createHash3("sha256").update(encoded).digest("hex");
}
function sourceSummary(snapshot) {
  const { observations, wallObservations, elapsedObservations, retries } = snapshot.coverage;
  return fingerprint([snapshot.reference, observations, wallObservations, elapsedObservations, retries, snapshot.measurements]);
}
function boundaryTime(boundary) {
  return boundary.timestamp && new Date(boundary.timestamp).toISOString();
}
function portableSource(records2, sourceId) {
  const { reference } = records2[0];
  const scopeReference = fingerprint(reference);
  let latest = -Infinity;
  for (const record4 of records2) {
    if (fingerprint(record4.reference) !== scopeReference) return void 0;
    const endpoint = record4.kind === "span" ? record4.end ?? record4.timestamp : record4.timestamp;
    if (endpoint) latest = Math.max(latest, Date.parse(endpoint));
  }
  const snapshot = buildHistoryCheckpoint(records2, {
    reference,
    sourceId,
    generation: 1,
    evidenceId: sourceId,
    observedAt: Number.isFinite(latest) ? new Date(latest).toISOString() : void 0
  });
  if (snapshot.coverage.conflictingIdentities) return void 0;
  const contents = fingerprint([...new Set(records2.map(fingerprint))].sort());
  return { snapshot, contents };
}
async function readHistoryReport(directory, options2 = {}) {
  const tasks = /* @__PURE__ */ new Map();
  const measurements = newHistoryMeasurements();
  const locators = /* @__PURE__ */ new Map();
  const diagnostics = /* @__PURE__ */ new Map();
  const issue = (code) => diagnostics.set(code, (diagnostics.get(code) ?? 0) + 1);
  const coverage = {
    latestSourceSnapshots: 0,
    latestTaskMarkers: 0,
    supersededSnapshots: 0,
    unreadableLatestSnapshots: 0,
    unassociatedSourceSnapshots: 0,
    inputObservations: 0,
    observations: 0,
    wallObservations: 0,
    elapsedObservations: 0,
    retries: 0,
    duplicateObservations: 0,
    conflictingIdentities: 0,
    invalidObservations: 0,
    portableTaskClaims: 0,
    attempts: 0,
    verifiedTaskBoundaries: 0,
    verifiedTaskMarkers: 0,
    verifiedLeadTime: 0
  };
  let firstObservedAt = null, lastObservedAt = null;
  const localSources = options2.portable ? /* @__PURE__ */ new Map() : void 0;
  function useBoundary(raw, allowedRuns) {
    const normalized = observationSchema.safeParse(raw);
    if (!normalized.success || !exactHistoryBoundary(normalized.data)) return;
    const boundary = normalized.data;
    const key2 = taskKey(boundary.reference);
    if (!key2 || allowedRuns && !allowedRuns.has(JSON.stringify([key2, boundary.reference.runId]))) return;
    addReference(tasks, boundary.reference);
    const task2 = tasks.get(key2);
    boundary.timestamp = boundaryTime(boundary);
    const identity = observationKey(boundary);
    const previous = task2.boundaries.get(identity);
    if (previous === null) return;
    if (previous && (previous.outcome !== boundary.outcome || previous.timestamp !== boundary.timestamp || previous.reference.milestone !== boundary.reference.milestone)) {
      task2.boundaries.set(identity, null);
      issue("conflicting-task-boundary");
      return;
    }
    if (!previous || JSON.stringify(boundary.evidence) < JSON.stringify(previous.evidence)) {
      task2.boundaries.set(identity, boundary);
    }
  }
  function observeAt(observedAt) {
    if (!observedAt) return;
    if (!firstObservedAt || observedAt < firstObservedAt) firstObservedAt = observedAt;
    if (!lastObservedAt || observedAt > lastObservedAt) lastObservedAt = observedAt;
  }
  function useSource(snapshot, key2) {
    coverage.latestSourceSnapshots++;
    if (!key2) coverage.unassociatedSourceSnapshots++;
    if (snapshot.measurements) {
      addHistoryMeasurements(measurements, snapshot.measurements);
      if (key2) addHistoryMeasurements(tasks.get(key2).measurements, snapshot.measurements);
    }
    for (const field of Object.keys(snapshot.coverage)) {
      coverage[field] += snapshot.coverage[field];
    }
  }
  for await (const result of readHistorySnapshots(directory)) {
    coverage.supersededSnapshots += result.superseded;
    if (result.issue) {
      coverage.unreadableLatestSnapshots++;
      issue(result.issue);
    }
    const snapshot = result.snapshot;
    if (!snapshot) continue;
    observeAt(snapshot.observedAt);
    const key2 = addReference(tasks, snapshot.reference);
    const { repository: repository2, runId } = snapshot.reference;
    if (options2.loadCaptain && key2 && snapshot.captainIntentId) {
      const locator = { repository: repository2, intentId: snapshot.captainIntentId };
      const locatorKey = JSON.stringify(locator);
      const item = locators.get(locatorKey) ?? { locator, allowedRuns: /* @__PURE__ */ new Set() };
      item.allowedRuns.add(JSON.stringify([key2, runId]));
      locators.set(locatorKey, item);
    }
    if ("projectionId" in snapshot) {
      coverage.latestTaskMarkers++;
      if (!options2.authorityRoot) {
        issue("unverified-task-projection");
        continue;
      }
      try {
        const boundaries = await readHistoryTaskMarker(options2.authorityRoot, snapshot);
        for (const boundary of boundaries) useBoundary(boundary);
        coverage.verifiedTaskMarkers++;
      } catch {
        issue("unverified-task-projection");
      }
      continue;
    }
    localSources?.set(sourceKey(snapshot.reference, snapshot.sourceId), sourceSummary(snapshot));
    useSource(snapshot, key2);
  }
  if (options2.authenticatedCaptain) {
    for await (const boundary of options2.authenticatedCaptain) useBoundary(boundary);
  }
  if (options2.loadCaptain) {
    for (const { locator, allowedRuns } of locators.values()) {
      try {
        for (const boundary of await options2.loadCaptain(locator)) useBoundary(boundary, allowedRuns);
      } catch {
        issue("captain-lookup-failed");
      }
    }
  }
  if (options2.portable) {
    const sources = /* @__PURE__ */ new Map();
    const seen = /* @__PURE__ */ new Map();
    const conflicts = /* @__PURE__ */ new Set();
    const taskClaims = /* @__PURE__ */ new Map();
    for await (const batch of options2.portable) {
      if (batch.observations.length > maxObservations || (batch.authenticatedCaptain?.length ?? 0) > maxObservations) {
        issue("portable-batch-limit");
        continue;
      }
      for (const value of batch.authenticatedCaptain ?? []) useBoundary(value);
      const groups = /* @__PURE__ */ new Map();
      for (const value of batch.observations) {
        const parsed = observationSchema.safeParse(value);
        if (!parsed.success) {
          issue("invalid-portable-observation");
          continue;
        }
        const observation = parsed.data;
        if (observation.kind === "task") {
          const key3 = JSON.stringify([observationKey(observation), observation.outcome, boundaryTime(observation)]);
          taskClaims.set(key3, observation);
          continue;
        }
        const key2 = sourceKey(observation.reference, observation.evidence.id);
        const group3 = groups.get(key2) ?? [];
        group3.push(observation);
        groups.set(key2, group3);
      }
      for (const [key2, records2] of groups) {
        if (conflicts.has(key2)) continue;
        const candidate = portableSource(records2, records2[0].evidence.id);
        const local = localSources?.get(key2);
        const prior = seen.get(key2);
        if (!candidate || local !== void 0 && local !== sourceSummary(candidate.snapshot) || prior !== void 0 && prior !== candidate.contents) {
          conflicts.add(key2);
          sources.delete(key2);
          issue("conflicting-portable-scope");
        } else if (prior === void 0) {
          seen.set(key2, candidate.contents);
          if (local === void 0) sources.set(key2, candidate.snapshot);
        }
      }
    }
    for (const [, snapshot] of [...sources].sort(([a], [b]) => a.localeCompare(b))) {
      observeAt(snapshot.observedAt);
      useSource(snapshot, addReference(tasks, snapshot.reference));
    }
    for (const claim of taskClaims.values()) {
      const key2 = taskKey(claim.reference);
      if (!key2) continue;
      const task2 = tasks.get(key2);
      const verified = task2?.boundaries.get(observationKey(claim));
      if (verified?.outcome === claim.outcome && verified.timestamp === boundaryTime(claim)) continue;
      coverage.portableTaskClaims++;
      if (!task2) addReference(tasks, claim.reference);
    }
  }
  const population = emptyCounts();
  const dimensions = {
    repository: /* @__PURE__ */ new Map(),
    milestone: /* @__PURE__ */ new Map(),
    approvedStartDayUtc: /* @__PURE__ */ new Map(),
    terminalDayUtc: /* @__PURE__ */ new Map()
  };
  for (const task2 of tasks.values()) {
    const facts = summarizeTask(task2, issue);
    const measured = historyMeasurementReport(task2.measurements);
    coverage.attempts += task2.attempts.size;
    coverage.verifiedTaskBoundaries += [...task2.boundaries.values()].filter(Boolean).length;
    if (facts.leadTimeMs !== void 0) coverage.verifiedLeadTime++;
    population.population++;
    population[facts.outcome]++;
    for (const dimension of Object.keys(dimensions)) {
      const key2 = facts[dimension];
      const map = dimensions[dimension];
      const row = map.get(key2) ?? { ...emptyCounts(), leadTimes: [], measurements: newHistoryMeasurements() };
      row.population++;
      row[facts.outcome]++;
      if (facts.leadTimeMs !== void 0) row.leadTimes.push(facts.leadTimeMs);
      addHistoryMeasurements(row.measurements, measured);
      map.set(key2, row);
    }
  }
  const rows = (values) => [...values].sort(([a], [b]) => a.localeCompare(b)).map(([key2, { leadTimes, measurements: measurements2, ...counts }]) => ({
    key: key2,
    ...counts,
    leadTime: distribution(leadTimes),
    measurements: historyMeasurementReport(measurements2)
  }));
  return {
    schemaVersion: 1,
    coverage: { ...coverage, firstObservedAt, lastObservedAt },
    population,
    measurements: historyMeasurementReport(measurements),
    rollups: {
      repository: rows(dimensions.repository),
      milestone: rows(dimensions.milestone),
      approvedStartDayUtc: rows(dimensions.approvedStartDayUtc),
      terminalDayUtc: rows(dimensions.terminalDayUtc)
    },
    diagnostics: [...diagnostics].sort(([a], [b]) => a.localeCompare(b)).map(([code, count5]) => ({ code, count: count5 }))
  };
}

// src/metrics/portable.ts
init_zod();
init_aggregate();
init_contract();
import { createHash as createHash4 } from "node:crypto";
var format = "captain-metrics-portable";
var attestationKind = "captain-metrics-projection-attestation";
var maxArtifactsPerObservation = 32;
var id4 = external_exports.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:/@+#-]{0,179}$/);
var revision = external_exports.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/);
var sha2562 = external_exports.string().regex(/^[a-f0-9]{64}$/);
var byteDigest = external_exports.object({ sha256: sha2562, byteLength: external_exports.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER) }).strict();
var custodyPath = external_exports.string().max(500).refine((value) => !/[\\:\p{Cc}\p{Cf}]/u.test(value) && value.split("/").every((part) => part !== "" && part !== "." && part !== ".."));
var portableEvidenceRefSchema = byteDigest.extend({
  repository: id4,
  commit: revision,
  path: custodyPath
}).strict();
var portableMetricsBindingSchema = external_exports.object({
  intentId: id4.optional(),
  baseSha: revision.optional(),
  testedSha: revision.optional(),
  integratedSha: revision.optional(),
  artifacts: external_exports.array(portableEvidenceRefSchema).max(maxArtifactsPerObservation).optional()
}).strict();
var entrySchema = portableMetricsBindingSchema.extend({
  id: id4,
  producer: external_exports.object({ name: id4, version: id4 }).strict(),
  repository: id4,
  taskId: id4.optional(),
  runId: id4,
  attemptId: id4,
  checkId: id4.optional(),
  sourceRunId: id4.optional(),
  sourceRevision: revision,
  sourceRevisionRole: external_exports.enum(["base", "tested", "artifact"]).optional(),
  sourceSha256: sha2562.optional(),
  observation: byteDigest,
  origin: external_exports.object({ kind: external_exports.literal("captain-signed-run-payload"), receiptSha256: sha2562 }).strict().optional()
}).strict();
var manifestSchema = external_exports.object({
  schemaVersion: external_exports.literal(1),
  format: external_exports.literal(format),
  reportAlgorithmVersion: external_exports.literal(1),
  bundle: byteDigest,
  entries: external_exports.array(entrySchema).max(maxObservations),
  captainProjection: byteDigest.optional()
}).strict();
var bundleSchema = external_exports.object({
  schemaVersion: external_exports.literal(1),
  observations: external_exports.array(observationSchema).max(maxObservations)
}).strict();
var portableMetricsAttestationSchema = external_exports.object({
  schemaVersion: external_exports.literal(1),
  kind: external_exports.literal(attestationKind),
  manifest: portableEvidenceRefSchema,
  bundle: byteDigest,
  captainProjection: byteDigest
}).strict();
function encode(value) {
  return Buffer.from(JSON.stringify(value) + "\n", "utf8");
}
function digest2(bytes) {
  return { sha256: createHash4("sha256").update(bytes).digest("hex"), byteLength: bytes.byteLength };
}
function sameDigest(left, right) {
  return left.sha256 === right.sha256 && left.byteLength === right.byteLength;
}
function compare(left, right) {
  return left < right ? -1 : left === right ? 0 : 1;
}
function readBytes(schema, bytes, name, limit, list) {
  if (bytes.byteLength > limit) throw new Error(`Portable metrics ${name} exceeds its byte bound`);
  let data;
  try {
    data = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error(`Portable metrics ${name} is not valid UTF-8 JSON`);
  }
  if (list && data && typeof data === "object") {
    const rows = data[list];
    if (Array.isArray(rows) && rows.length > maxObservations) throw new Error(`Portable metrics ${name} exceeds its count bound`);
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new Error(`Invalid portable metrics ${name} schema`);
  return parsed.data;
}
function hasCaptainClaim(value) {
  return value.kind === "task" || value.producer.name === "captain" || value.evidence.authority === "captain";
}
function orderedObservations(values) {
  const result = normalizeObservations(values, () => {
  });
  if (result.conflictedIdentities) throw new Error("Portable metrics observations contain conflicting producer identities");
  return result.observations.sort((left, right) => compare(observationKey(left), observationKey(right)));
}
function entry(value, binding) {
  const { repository: repository2, taskId, runId, attemptId, revision: sourceRevision, revisionRole } = value.reference;
  const baseSha = revisionRole === "base" ? sourceRevision : binding?.baseSha;
  const testedSha = revisionRole === "tested" ? sourceRevision : binding?.testedSha;
  if (binding?.baseSha && binding.baseSha !== baseSha) throw new Error("Portable metrics base revision disagrees with the observation");
  if (binding?.testedSha && binding.testedSha !== testedSha) throw new Error("Portable metrics tested revision disagrees with the observation");
  const artifacts = binding?.artifacts?.slice().sort((left, right) => compare(
    JSON.stringify([left.repository, left.commit, left.path]),
    JSON.stringify([right.repository, right.commit, right.path])
  ));
  if (artifacts?.some((value2, index) => {
    const prior = artifacts[index - 1];
    return prior && value2.repository === prior.repository && value2.commit === prior.commit && value2.path === prior.path;
  })) throw new Error("Portable metrics catalog contains duplicate custody paths");
  let origin;
  if (hasCaptainClaim(value)) {
    if (value.producer.name !== "captain" || value.evidence.authority !== "captain" || !value.evidence.sha256) {
      throw new Error("Selected authenticated Captain projection requires a signed receipt digest");
    }
    origin = { kind: "captain-signed-run-payload", receiptSha256: value.evidence.sha256 };
  }
  const paths = [value.evidence.id, value.reference.artifactId];
  if (paths.some((path9) => path9 && /^(?:[A-Za-z]:[/\\]|[/\\])/.test(path9))) {
    throw new Error("Portable metrics evidence IDs must exclude private absolute paths");
  }
  return entrySchema.parse({
    id: value.id,
    producer: value.producer,
    repository: repository2,
    taskId,
    runId,
    attemptId,
    checkId: value.kind === "span" ? value.sourceStageId ?? value.id : void 0,
    sourceRunId: value.kind === "span" ? value.sourceRunId : void 0,
    sourceRevision,
    sourceRevisionRole: revisionRole,
    intentId: binding?.intentId,
    baseSha,
    testedSha,
    integratedSha: binding?.integratedSha,
    artifacts,
    sourceSha256: value.evidence.sha256,
    observation: digest2(encode(value)),
    origin
  });
}
function projection(entries2) {
  const authenticated = entries2.flatMap((value) => value.origin ? [{ observation: value.observation, origin: value.origin }] : []);
  if (authenticated.length) return digest2(encode(authenticated));
}
function buildPortableMetrics({ observations, authenticatedCaptain = [], bindings }) {
  if (observations.length + authenticatedCaptain.length > maxObservations || (bindings?.size ?? 0) > maxObservations) {
    throw new Error("Portable metrics observations exceed the count bound");
  }
  let sourceBytes = 0;
  const parseObservation = (raw) => {
    const value = observationSchema.parse(raw);
    sourceBytes += encode(value).byteLength;
    if (sourceBytes > maxSourceBytes) throw new Error("Portable metrics source observations exceed the byte bound");
    return value;
  };
  const candidates = observations.map(parseObservation);
  const authenticated = authenticatedCaptain.map(parseObservation);
  if (candidates.some(hasCaptainClaim) || authenticated.some((value) => !hasCaptainClaim(value))) {
    throw new Error("Captain evidence must come from the selected authenticated Captain projection");
  }
  const selected = orderedObservations([...candidates, ...authenticated]);
  const remaining = new Map(bindings);
  let entryBytes = 0;
  const entries2 = selected.map((value) => {
    const key2 = observationKey(value);
    const metadata2 = remaining.get(key2);
    remaining.delete(key2);
    const record4 = entry(value, metadata2 && portableMetricsBindingSchema.parse(metadata2));
    entryBytes += encode(record4).byteLength;
    if (entryBytes > maxSourceBytes) throw new Error("Portable metrics manifest entries exceed the byte bound");
    return record4;
  });
  if (remaining.size) throw new Error("Portable metrics binding does not name a selected observation");
  const bundle = encode({ schemaVersion: 1, observations: selected });
  const bundleDigest = digest2(bundle);
  const manifest = encode({ schemaVersion: 1, format, reportAlgorithmVersion: 1, bundle: bundleDigest, entries: entries2, captainProjection: projection(entries2) });
  if (bundle.byteLength > maxSourceBytes || manifest.byteLength > maxSourceBytes) {
    throw new Error("Portable metrics export exceeds the per-file byte bound");
  }
  return { manifest, bundle, manifestDigest: digest2(manifest), bundleDigest };
}
function custodyReference(value) {
  const parsed = portableEvidenceRefSchema.safeParse(value);
  if (!parsed.success) throw new Error("Invalid portable metrics custody reference");
  return parsed.data;
}
function verifyPortableEvidenceBytes(reference, bytes) {
  const pin = custodyReference(reference);
  return bytes.byteLength === pin.byteLength && sameDigest(pin, digest2(bytes));
}
function authenticate(options2, manifest) {
  const { trust, attestation } = options2;
  if (!trust && !attestation) return { integrity: "self-consistent", origin: "not-attested" };
  if (!trust || Boolean(trust.attestation) !== Boolean(attestation)) {
    throw new Error("Portable metrics attestation requires independently trusted custody references and attestation bytes");
  }
  const manifestPin = custodyReference(trust.manifest);
  if (!verifyPortableEvidenceBytes(manifestPin, options2.manifest)) throw new Error("Portable metrics manifest differs from the trusted custody digest");
  if (!attestation || !trust.attestation) return { integrity: "custody-pinned", origin: "not-attested" };
  const attestationPin = custodyReference(trust.attestation);
  const claim = readBytes(portableMetricsAttestationSchema, attestation, "attestation", 8192);
  if (!verifyPortableEvidenceBytes(attestationPin, attestation)) throw new Error("Portable metrics attestation differs from the trusted custody digest");
  if (!manifest.captainProjection || JSON.stringify(claim.manifest) !== JSON.stringify(manifestPin) || !sameDigest(claim.bundle, manifest.bundle) || !sameDigest(claim.captainProjection, manifest.captainProjection)) {
    throw new Error("The custody attestation does not bind this exact manifest, bundle and Captain projection");
  }
  return { integrity: "custody-pinned", origin: "custodian-attested" };
}
function replayPortableMetrics(options2) {
  const manifest = readBytes(manifestSchema, options2.manifest, "manifest", maxSourceBytes, "entries");
  if (options2.bundle.byteLength > maxSourceBytes) throw new Error("Portable metrics bundle exceeds its byte bound");
  if (!sameDigest(manifest.bundle, digest2(options2.bundle))) throw new Error("Portable metrics bundle integrity check failed");
  const { observations } = readBytes(bundleSchema, options2.bundle, "bundle", maxSourceBytes, "observations");
  if (manifest.entries.length !== observations.length) throw new Error("Portable metrics manifest entry count disagrees with the bundle");
  const selected = orderedObservations(observations);
  if (JSON.stringify(selected) !== JSON.stringify(observations)) throw new Error("Portable metrics bundle observations are not canonical");
  for (const [index, item] of manifest.entries.entries()) {
    const { intentId, baseSha, testedSha, integratedSha, artifacts } = item;
    const rebuilt = entry(selected[index], { intentId, baseSha, testedSha, integratedSha, artifacts });
    if (JSON.stringify(item) !== JSON.stringify(rebuilt)) throw new Error("Portable metrics manifest entry does not match its observation");
  }
  const selectedProjection = projection(manifest.entries);
  if (JSON.stringify(selectedProjection) !== JSON.stringify(manifest.captainProjection)) {
    throw new Error("Portable metrics manifest Captain projection digest disagrees with the selected records");
  }
  const status = authenticate(options2, manifest);
  const authenticatedCaptain = status.origin === "custodian-attested" ? selected.filter(hasCaptainClaim) : [];
  const authenticatedBoundaries = authenticatedCaptain.filter((value) => value.kind === "task");
  return {
    manifest,
    ...status,
    observations: selected,
    authenticatedCaptain,
    manifestDigest: digest2(options2.manifest),
    report: aggregateMetrics(selected, authenticatedBoundaries)
  };
}

// src/metrics/portable-storage.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import { link as link3, mkdir as mkdir3, open as open3, realpath as realpath2, unlink as unlink3 } from "node:fs/promises";
import path3 from "node:path";
async function publishBytes(target, content) {
  const temporary = target + "." + randomUUID2() + ".tmp";
  const handle = await open3(temporary, "wx", 384);
  try {
    try {
      await handle.writeFile(content);
      await handle.sync();
    } finally {
      await handle.close();
    }
    try {
      await link3(temporary, target);
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      const prior = await readMetricsInput(target, content.byteLength, true);
      if (!Buffer.from(prior, "utf8").equals(content)) throw new Error("Portable metrics destination already contains different bytes");
    }
  } finally {
    await unlink3(temporary);
  }
}
async function canonicalDestination(directory) {
  try {
    return await realpath2(directory);
  } catch (error) {
    const parent = path3.dirname(directory);
    if (error.code !== "ENOENT" || parent === directory) throw error;
    return path3.join(await canonicalDestination(parent), path3.basename(directory));
  }
}
async function writePortableMetrics(directory, options2) {
  const output = buildPortableMetrics(options2);
  directory = path3.resolve(directory);
  if (path3.relative(directory, await canonicalDestination(directory)) !== "") {
    throw new Error("Portable metrics destination must use real directories");
  }
  await mkdir3(directory, { recursive: true, mode: 448 });
  if (path3.relative(directory, await realpath2(directory)) !== "") throw new Error("Portable metrics destination changed");
  await publishBytes(path3.join(directory, "bundle.json"), output.bundle);
  await publishBytes(path3.join(directory, "manifest.json"), output.manifest);
  return { manifest: output.manifestDigest, bundle: output.bundleDigest };
}

// src/metrics/cli.ts
init_zod();
init_aggregate();
import { createHash as createHash15 } from "node:crypto";
import { parseArgs } from "node:util";

// src/metrics/captain-adapter.ts
init_authority();
init_lifecycle();
init_run_validation();
import { createHash as createHash8 } from "node:crypto";
import { opendir as opendir2 } from "node:fs/promises";
import path7 from "node:path";
init_contract();
var maxRunRevisions = 512;
var maxInventoryEntries = 25e3;
var revisionBucket = "run-revisions";
var watermarkBucket = "run-watermarks";
var sha2563 = /^[a-f0-9]{64}$/;
var digest4 = (value) => createHash8("sha256").update(JSON.stringify(value)).digest("hex");
async function selectedRevisions(root, bucket2, intentId) {
  const revisions = [];
  const prefix = intentId + "-";
  try {
    const directory = await opendir2(path7.join(root, bucket2));
    let inspected = 0;
    for await (const entry2 of directory) {
      if (++inspected > maxInventoryEntries) throw new Error("Captain metrics authority inventory exceeds the scan bound");
      if (!entry2.name.startsWith(prefix)) continue;
      const match = /^(0|[1-9][0-9]*)\.json$/.exec(entry2.name.slice(prefix.length));
      if (!match) continue;
      const revision2 = Number(match[1]);
      if (revision2 >= maxRunRevisions || revisions.length >= maxRunRevisions) {
        throw new Error("Captain metrics run exceeds its revision limit");
      }
      revisions.push(revision2);
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return revisions.sort((left, right) => left - right);
}
function exactProof(run2) {
  const source2 = run2.committedState;
  const proof = run2.evidence.filter((item) => item.kind === "proof_passed").at(-1);
  return Boolean(source2 && source2.status === "" && proof?.head === source2.head && proof?.tree === source2.tree);
}
function acceptance(run2) {
  if (run2.phase !== "complete" || run2.status !== "green" || !exactProof(run2)) return;
  const requiredChecks = run2.policy.hitlChecks?.map((item) => item.id) ?? [];
  if (!requiredChecks.length) return {};
  const review = run2.evidence.filter((item) => item.kind === "plan_review").at(-1);
  const checkIds = review?.checkIds;
  if (review?.decision !== "accept" || review.proofHead !== run2.committedState?.head || !Array.isArray(checkIds) || checkIds.length !== requiredChecks.length || !requiredChecks.every((id6) => checkIds.includes(id6))) return;
  return typeof review.recordedAt === "string" ? { timestamp: review.recordedAt } : {};
}
async function readCaptainObservations(options2) {
  const { authorityRoot, intentId, repository: repository2 } = options2;
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(intentId)) throw new Error("Invalid Captain metrics intent selector");
  const [revisions, watermarks] = await Promise.all([
    selectedRevisions(authorityRoot, revisionBucket, intentId),
    selectedRevisions(authorityRoot, watermarkBucket, intentId)
  ]);
  if (!revisions.length || revisions.some((value, index) => value !== index)) {
    throw new Error("Captain metrics requires a contiguous signed run revision chain");
  }
  if (watermarks.length !== revisions.length || watermarks.some((value, index) => value !== revisions[index])) {
    throw new Error("Captain metrics run revisions and watermarks disagree; retry after the authority writer settles");
  }
  let remainingBytes = maxSourceBytes;
  function read(bucket2, key2) {
    return readAuthorizedReadOnly(authorityRoot, bucket2, key2, async (file, kind) => {
      const limit = kind === "key" ? 1024 : remainingBytes;
      const text2 = await readMetricsInput(file, limit, true);
      if (kind === "envelope") remainingBytes -= Buffer.byteLength(text2, "utf8");
      return text2;
    });
  }
  const observations = [];
  const checkAttempts = /* @__PURE__ */ new Set();
  let previous;
  let previousDigest;
  let accepted;
  let unfinished;
  for (const revision2 of revisions) {
    const key2 = intentId + "-" + revision2;
    const run2 = await read(revisionBucket, key2);
    const watermark = await read(watermarkBucket, key2);
    const runDigest = digest4(run2);
    if (run2.intentId !== intentId || run2.revision !== revision2 || run2.previousRevisionSha256 !== previousDigest || watermark.schemaVersion !== 1 || watermark.intentId !== intentId || watermark.runId !== run2.runId || watermark.revision !== revision2 || watermark.previousRevisionSha256 !== previousDigest || watermark.runSha256 !== runDigest) throw new Error("Captain metrics signed run revision binding is invalid");
    assertRunRevisionTransition(previous, run2);
    const taskId = run2.taskId;
    if (!taskId || !Array.isArray(run2.evidence)) throw new Error("Captain metrics requires a signed task identity and evidence history");
    const priorEvidence = previous?.evidence ?? [];
    if (run2.evidence.length < priorEvidence.length || JSON.stringify(run2.evidence.slice(0, priorEvidence.length)) !== JSON.stringify(priorEvidence)) {
      throw new Error("Captain metrics signed run evidence is not append-only");
    }
    const artifactId = revisionBucket + "/" + key2;
    const observation = (id6, source3, attemptId = "captain-r" + revision2) => ({
      schemaVersion: 1,
      id: id6,
      reference: {
        schemaVersion: 1,
        repository: repository2,
        taskId,
        runId: run2.runId,
        attemptId,
        revision: source3,
        artifactId
      },
      producer: { name: "captain", version: "authority-v" + run2.schemaVersion },
      evidence: { id: artifactId, authority: "captain", sha256: runDigest },
      confidence: "exact"
    });
    if (!previous) observations.push(observationSchema.parse({
      ...observation("captain-task-start", run2.baseHead),
      kind: "task",
      outcome: "approved-start",
      timestamp: run2.startedAt
    }));
    const appended = run2.evidence.slice(priorEvidence.length);
    const source2 = run2.committedState;
    const proofCompleted = source2 && appended.some((item) => item.kind === "proof_passed") && exactProof(run2);
    const scopes = proofScopes(run2);
    for (const [offset, item] of appended.entries()) {
      if (!source2 || typeof item.scope !== "string" || typeof item.exitCode !== "number" || !Number.isSafeInteger(item.exitCode) || typeof item.commandSha256 !== "string" || !sha2563.test(item.commandSha256)) continue;
      const checkpoint = item.kind === "checkpoint_verification" && checkpointScopes.some((scope) => scope === item.scope) && item.head === source2.head && item.tree === source2.tree;
      const configuredCommand = run2.policy.commands[item.scope];
      const fullProof = item.kind === void 0 && scopes.includes(item.scope) && (item.proofReceiptVersion === void 0 ? proofCompleted && item.exitCode === 0 : item.proofReceiptVersion === 1 && source2.status === "" && item.head === source2.head && item.tree === source2.tree && typeof configuredCommand === "string" && configuredCommand.length > 0 && item.commandSha256 === createHash8("sha256").update(configuredCommand).digest("hex"));
      if (!checkpoint && !fullProof) continue;
      const reason = checkpoint ? "checkpoint-check" : "proof-check";
      const checkIdentity = JSON.stringify([source2.head, reason, item.scope]);
      const retry = checkAttempts.has(checkIdentity);
      checkAttempts.add(checkIdentity);
      const attemptId = "captain-r" + revision2 + "-e" + (priorEvidence.length + offset);
      observations.push(observationSchema.parse({
        ...observation("captain-" + reason, source2.head, attemptId),
        kind: "span",
        activity: item.scope === "build" ? "build" : "verification",
        reason,
        phase: item.scope,
        tool: "captain",
        outcome: item.exitCode === 0 ? "passed" : "failed",
        ...retry ? { retry: true } : {}
      }));
    }
    if (previous && previous.status === "paused" !== (run2.status === "paused")) {
      const reason = run2.status === "paused" ? "pause" : "resume";
      const interrupted = appended.some((item) => item.kind === "session_interruption");
      observations.push(observationSchema.parse({
        ...observation("captain-" + reason, executionHead(run2)),
        kind: "span",
        activity: "lifecycle",
        reason,
        outcome: interrupted ? "interrupted" : "completed",
        tool: "captain"
      }));
    }
    const completion = acceptance(run2);
    if (completion) {
      const head = run2.committedState.head;
      if (accepted?.reference.revision !== head) accepted = observationSchema.parse({
        ...observation("captain-task-accepted", head),
        kind: "task",
        outcome: "accepted",
        ...completion
      });
    } else {
      accepted = void 0;
      if (revision2 === revisions.length - 1) unfinished = observationSchema.parse({
        ...observation("captain-task-unfinished", executionHead(run2)),
        kind: "task",
        outcome: "unfinished"
      });
    }
    if (observations.length >= maxObservations) throw new Error("Captain metrics observation limit exceeded");
    previous = run2;
    previousDigest = runDigest;
  }
  const terminal = accepted ?? unfinished;
  if (terminal) observations.push(terminal);
  return observations;
}

// src/metrics/capture.ts
init_workspace();
init_contract();
import { spawn as spawn3 } from "node:child_process";
import { createHash as createHash9 } from "node:crypto";
import { mkdir as mkdir5, open as open6, realpath as realpath5 } from "node:fs/promises";
import { constants as constants3 } from "node:os";
import path8 from "node:path";
var maxCaptureRecordBytes = 32 * 1024;
var CaptureUnavailable = class extends Error {
};
async function exactCleanRevision(root, revision2) {
  await withReadOnlyGit(async () => {
    const args = ["rev-parse", "--verify", "HEAD^{commit}"];
    if (await git(args, root) !== revision2) throw new CaptureUnavailable("The checkout HEAD differs from the requested revision.");
    const { status, uninspected } = await readOnlyWorktreeStatus(root, false, "none");
    if (status || uninspected.length > 0) throw new CaptureUnavailable("The checkout has changes or unverified source paths.");
    if (await git(args, root) !== revision2) throw new CaptureUnavailable("The checkout HEAD changed during inspection.");
  });
}
function inside(parent, candidate) {
  const relative = path8.relative(parent, candidate);
  return relative === "" || relative !== ".." && !relative.startsWith(`..${path8.sep}`) && !path8.isAbsolute(relative);
}
async function destination(directory) {
  try {
    return await realpath5(directory);
  } catch (error) {
    const parent = path8.dirname(directory);
    if (error.code !== "ENOENT" || parent === directory) throw error;
    return path8.join(await destination(parent), path8.basename(directory));
  }
}
async function writeRecord(file, span2) {
  const serialized = `${JSON.stringify(observationSchema.parse(span2))}
`;
  if (Buffer.byteLength(serialized, "utf8") > maxCaptureRecordBytes) throw new CaptureUnavailable("The capture record exceeds 32 KiB.");
  const handle = await open6(file, "wx", 384).catch((error) => {
    if (error.code === "EEXIST") {
      throw new CaptureUnavailable("The observation already exists. Use a new ID for a distinct invocation.");
    }
    throw error;
  });
  try {
    await handle.writeFile(serialized);
    await handle.sync();
  } finally {
    await handle.close();
  }
}
function startFailure(error) {
  const missing = error.code === "ENOENT";
  console.error(missing ? "The capture command executable was not found." : "The capture command could not start.");
  return { code: missing ? 127 : 126, outcome: "failed" };
}
async function run(options2) {
  try {
    const child = spawn3(options2.executable, options2.args, { cwd: options2.cwd, stdio: "inherit", shell: false, windowsHide: true });
    return await new Promise((resolve) => {
      let failedStart;
      let interrupted = false;
      function forwardSignal(signal) {
        interrupted = child.kill(signal) || interrupted;
      }
      process.on("SIGINT", forwardSignal);
      process.on("SIGTERM", forwardSignal);
      child.on("error", (error) => {
        if (child.pid === void 0) failedStart = startFailure(error);
      });
      child.once("close", (code, signal) => {
        process.off("SIGINT", forwardSignal);
        process.off("SIGTERM", forwardSignal);
        resolve(failedStart ?? (signal ? { code: 128 + constants3.signals[signal], outcome: "interrupted" } : { code: code ?? 1, outcome: interrupted ? "interrupted" : code === 0 ? "completed" : "failed" }));
      });
    });
  } catch (error) {
    return startFailure(error);
  }
}
async function startCapture(options2) {
  const { activity, reason, reference, id: id6, evidenceId, tool, timingRole, retry, dependsOn } = options2;
  const [root, gitDir, commonGitDir] = (await withReadOnlyGit(() => git([
    "rev-parse",
    "--path-format=absolute",
    "--show-toplevel",
    "--git-dir",
    "--git-common-dir"
  ], options2.cwd))).split(/\r?\n/);
  if (![root, gitDir, commonGitDir].every((directory2) => directory2 && path8.isAbsolute(directory2))) {
    throw new CaptureUnavailable("The worktree and Git directories could not be resolved.");
  }
  await exactCleanRevision(root, reference.revision);
  const span2 = {
    schemaVersion: 1,
    kind: "span",
    activity,
    reason,
    reference,
    id: id6,
    tool,
    timingRole,
    retry,
    dependsOn,
    producer: { name: "captain-metrics-capture", version: "1" },
    confidence: "exact",
    evidence: { id: evidenceId, authority: "runner" },
    outcome: "open"
  };
  const stem = createHash9("sha256").update(observationKey(span2)).digest("hex");
  const directory = await destination(path8.resolve(options2.cwd, options2.outputDirectory));
  if (inside(gitDir, directory) || inside(commonGitDir, directory)) {
    throw new CaptureUnavailable("Choose a metrics output directory outside Git metadata.");
  }
  const startFile = path8.join(directory, `${stem}.started.json`);
  const terminalFile = path8.join(directory, `${stem}.completed.json`);
  if (inside(root, directory)) {
    try {
      const candidates = [startFile, terminalFile].map((file) => path8.relative(root, file).split(path8.sep).join("/"));
      const ignored = await withReadOnlyGit(() => git(["check-ignore", "--", ...candidates], root));
      if (ignored.split(/\r?\n/).length !== candidates.length) throw new Error("capture output is not entirely ignored");
    } catch {
      throw new CaptureUnavailable("Choose a Git-ignored output directory or a directory outside the worktree.");
    }
  }
  await mkdir5(directory, { recursive: true, mode: 448 });
  if (path8.relative(directory, await realpath5(directory)) !== "") throw new CaptureUnavailable("The metrics output directory changed during capture setup.");
  span2.timestamp = (/* @__PURE__ */ new Date()).toISOString();
  await writeRecord(startFile, span2);
  return { root, terminalFile, span: span2 };
}
function captureWarning(error, stage) {
  const detail = error instanceof CaptureUnavailable ? error.message : "The repository checks or local record write failed.";
  console.error(`Could not ${stage} the metrics capture. ${detail}`);
}
async function captureMetrics(options2) {
  const started = await startCapture(options2).catch((error) => {
    captureWarning(error, "start");
  });
  const startedAt = (/* @__PURE__ */ new Date()).toISOString();
  const monotonicStart = performance.now();
  const result = await run(options2);
  const elapsedMs = performance.now() - monotonicStart;
  const end = (/* @__PURE__ */ new Date()).toISOString();
  if (started) {
    try {
      await exactCleanRevision(started.root, options2.reference.revision);
      const comparable = Date.parse(end) >= Date.parse(startedAt) && Date.parse(startedAt) >= Date.parse(started.span.timestamp);
      const alignedEnd = comparable ? end : void 0;
      if (!alignedEnd) console.error("The wall clock moved backward during capture. Only monotonic elapsed time is available.");
      await writeRecord(started.terminalFile, {
        ...started.span,
        outcome: result.outcome,
        timestamp: startedAt,
        end: alignedEnd,
        elapsedMs,
        ...comparable ? {} : { wallClock: "uncertain" }
      });
    } catch (error) {
      captureWarning(error, "complete");
    }
  }
  return result.code;
}

// src/metrics/cli.ts
init_contract();

// src/metrics/unity-adapter.ts
init_zod();
init_contract();
import { createHash as createHash10 } from "node:crypto";
var buildEvidence = external_exports.object({
  SchemaVersion: external_exports.literal(1),
  Revision: external_exports.string(),
  UnityVersion: external_exports.string().regex(/^[A-Za-z0-9.]{1,30}$/),
  ProfileId: external_exports.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/),
  BuildResult: external_exports.enum(["Succeeded", "Failed", "Cancelled", "Unknown"]),
  Success: external_exports.boolean(),
  ArtifactSha256: external_exports.string().regex(/^[a-f0-9]{64}$/i).nullable().optional(),
  BuildSteps: external_exports.array(external_exports.string()).max(2e3)
});
var phases = {
  "Build player": "player-build",
  "Preprocess Player": "preprocess-player",
  "Build Player Scripts": "build-player-scripts",
  "Build player script assemblies": "player-script-assemblies",
  "Compile scripts": "compile-scripts",
  "Verify Build setup": "verify-build-setup",
  "Building scenes": "build-scenes",
  "Write asset files": "write-asset-files",
  "Writing asset files": "write-asset-files",
  "Postprocess built player": "postprocess-player",
  "Package assets": "package-assets"
};
function projectUnityBuild(text2, context) {
  const empty2 = (message) => ({ observations: [], diagnostics: [message] });
  if (Buffer.byteLength(text2) > maxSourceBytes) return empty2("Unity build report exceeds the input bound");
  let value;
  try {
    value = JSON.parse(text2);
  } catch {
    return empty2("Invalid Unity build report JSON");
  }
  const parsed = buildEvidence.safeParse(value);
  if (!parsed.success) return empty2("Unsupported Unity build report");
  const report = parsed.data;
  if (context.reference.revision !== report.Revision) return empty2("Unity build revision does not match the selected reference");
  if (report.Success !== (report.BuildResult === "Succeeded") || report.Success && !report.ArtifactSha256) {
    return empty2("Unity build outcome and artifact fields disagree");
  }
  const output = [];
  const reference = { ...context.reference, artifactId: context.reference.artifactId ?? report.ArtifactSha256?.toLowerCase() };
  const stack = [];
  let malformed = 0;
  for (const [index, row] of report.BuildSteps.entries()) {
    const timing = /^([^\r\n]{1,130}) \(depth=(\d{1,2}), duration=(\d{2}):([0-5]\d):([0-5]\d)(\.\d{1,7})?\)(?::|$)/.exec(row);
    if (!timing || Number(timing[2]) > stack.length) {
      malformed++;
      continue;
    }
    const [, name, depthText, hours, minutes, seconds, fraction] = timing;
    const depth = Number(depthText);
    const elapsedMs = 36e5 * Number(hours) + 6e4 * Number(minutes) + 1e3 * (Number(seconds) + Number(fraction ?? "0"));
    const phase = Object.hasOwn(phases, name) ? phases[name] : "other-build-step";
    const id6 = createHash10("sha256").update(JSON.stringify([report.ProfileId, index])).digest("hex");
    const outcome = depth === 0 ? { Succeeded: "passed", Failed: "failed", Cancelled: "cancelled", Unknown: "unknown" }[report.BuildResult] : "unknown";
    const span2 = {
      schemaVersion: 1,
      kind: "span",
      id: id6,
      reference,
      producer: { name: "unity-build-report", version: "1" },
      evidence: { id: context.evidenceId, authority: "runner" },
      confidence: "exact",
      activity: "build",
      reason: phase,
      phase,
      elapsedMs,
      outcome,
      tool: "unity",
      suite: report.ProfileId,
      timingRole: depth === 0 ? "envelope" : "activity",
      ...depth ? { parentId: stack[depth - 1].id } : {}
    };
    stack.length = depth;
    stack.push(span2);
    output.push(span2);
  }
  return { observations: output, diagnostics: malformed ? ["Invalid Unity build timing rows: " + malformed] : [] };
}

// src/metrics/text-report.ts
var formatter = new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 });
function duration2(ms) {
  if (ms == null || !Number.isFinite(ms)) return "unavailable";
  if (ms < 1e3) return formatter.format(ms) + " ms";
  if (ms < 6e4) return formatter.format(ms / 1e3) + " s";
  if (ms < 36e5) return formatter.format(ms / 6e4) + " min";
  return formatter.format(ms / 36e5) + " h";
}
function display(value) {
  const clean = value.replace(/[\p{Cc}\p{Cf}]/gu, " ");
  return clean.length > 110 ? clean.slice(0, 109) + "..." : clean;
}
function evidenceSuffix(ids) {
  const shown = ids.slice(0, 2).map(display);
  if (!shown.length) return "";
  if (ids.length > shown.length) shown.push("+" + (ids.length - shown.length));
  return " | evidence " + shown.join(", ");
}
function countsLabel(counts) {
  return `${counts.passed} passed, ${counts.failed} failed, ${counts.skipped} skipped, ${counts.cancelled} cancelled`;
}
function workloadLabel(workload2) {
  const scope = [
    workload2.project,
    workload2.taskType,
    workload2.estimateBucket,
    workload2.engine,
    workload2.lane,
    workload2.buildMode,
    workload2.hardware
  ].filter((value) => value !== null);
  const producer = workload2.producer.name + "@" + workload2.producer.version;
  return [workload2.repository, workload2.revision, ...scope, producer].map(display).join(" / ");
}
function beyond(total, limit, noun) {
  return total > limit ? [`  ${total - limit} more ${noun}. See JSON.`] : [];
}
function throughputRow(row) {
  return `  ${display(row.key)} | ${row.population} tasks, ${row.accepted} accepted, ${row.cancelled} cancelled, ${row.unfinished} unfinished | median qualifying lead ${duration2(row.leadTime.medianMs)} (${row.leadTime.sampleCount}/${row.accepted} accepted timed)`;
}
function timelinePriority(entry2) {
  if (entry2.kind === "task") return 0;
  if (entry2.kind !== "span") return 4;
  if (entry2.counts || entry2.activity === "lifecycle" || entry2.activity === "rework" || entry2.activity === "tool-friction" || entry2.activity === "waiting" || entry2.activity === "human-attention") return 1;
  if (entry2.timingRole === "envelope" || entry2.activity === "build") return 2;
  return 3;
}
function timelineLine(entry2) {
  const identity = [entry2.reference.runId, entry2.reference.attemptId].map(display).join("/");
  const prefix = `    ${entry2.timestamp ?? "time unavailable"} | ${identity}`;
  const authority = entry2.evidence.authority ?? "unknown";
  const proof = ` | authority ${authority}, ${entry2.confidence}${evidenceSuffix([entry2.evidence.id])}`;
  if (entry2.kind === "task") return `${prefix} | task record ${entry2.outcome}${proof}`;
  if (entry2.kind === "usage") return `${prefix} | usage observation ${display(entry2.provider)}${proof}`;
  const details = [entry2.testCase, entry2.phase, entry2.suite].filter((value) => value !== void 0);
  const label3 = details.length ? details.map(display).join(" / ") : display(entry2.reason);
  const elapsed2 = entry2.confidence === "unavailable" ? void 0 : entry2.elapsedMs ?? (entry2.timestamp && entry2.end ? Date.parse(entry2.end) - Date.parse(entry2.timestamp) : void 0);
  const linkage = entry2.dependsOn?.length ? " | depends on " + entry2.dependsOn.slice(0, 2).map(display).join(", ") + (entry2.dependsOn.length > 2 ? " ???" : "") : "";
  const counts = entry2.counts ? " | runner cases " + countsLabel(entry2.counts) : "";
  const resources = [
    entry2.resources?.cpuMs === void 0 ? "" : "CPU " + duration2(entry2.resources.cpuMs),
    entry2.resources?.peakRssBytes === void 0 ? "" : "peak RSS " + formatter.format(entry2.resources.peakRssBytes) + " bytes"
  ].filter(Boolean);
  const resourceSuffix = resources.length ? " | " + resources.join(", ") : "";
  return `${prefix} | ${entry2.activity} ${entry2.outcome} ${label3} | elapsed ${duration2(elapsed2)}${counts}${resourceSuffix}${linkage}${proof}`;
}
function taskLines(task2) {
  const timelineLimit = 6;
  const selected = task2.timeline.map((entry2, index) => ({ index, entry: entry2, priority: timelinePriority(entry2) })).sort((a, b) => a.priority - b.priority || a.index - b.index).slice(0, timelineLimit).sort((a, b) => a.index - b.index);
  return [
    `  ${display(task2.repository)} ${display(task2.taskId ?? "unassociated")} | ${task2.outcome} | ${task2.attempts} attempts, ${task2.retries} retries`,
    `    Lead ${duration2(task2.leadMs)} | active wall ${duration2(task2.activeWallMs)} | active process ${duration2(task2.processMs)} | overlapping activity ${duration2(task2.overlapMs)}`,
    `    Waiting overlapped by work ${duration2(task2.waitingOverlapWithWorkMs)} | blocked critical path ${duration2(task2.blockedCriticalPathMs)} | observed blocked dependency chain ${duration2(task2.observedBlockedDependencyChainMs)} | explicit human attention ${duration2(task2.explicitHumanMs)}`,
    `    Coverage ${task2.observations} observations, ${task2.unknownWallSpans} activity spans without wall intervals, ${task2.unknownElapsedSpans} spans without duration`,
    ...Object.entries(task2.activities).filter(([, timing]) => timing.observed).map(([activity, timing]) => `    ${activity} | inclusive ${duration2(timing.inclusiveMs)}, exclusive ${duration2(timing.exclusiveMs)}, process ${duration2(timing.processMs)} | ${timing.wallSamples}/${timing.observed} wall, ${timing.elapsedSamples}/${timing.observed} elapsed`),
    "    Selected timeline",
    ...selected.map(({ entry: entry2 }) => timelineLine(entry2)),
    ...beyond(task2.timeline.length, timelineLimit, "timeline observations").map((line) => "  " + line)
  ];
}
function formatMetricsReport(report) {
  const taskLimit = 5;
  const rollupLimit = 5;
  const detailLimit = 8;
  const outcomes = { accepted: 0, cancelled: 0, unfinished: 0 };
  const confidence = { exact: 0, derived: 0, estimated: 0, unavailable: 0 };
  for (const task2 of report.tasks) {
    outcomes[task2.outcome]++;
    for (const entry2 of task2.timeline) confidence[entry2.confidence]++;
  }
  const lines = [
    "Engineering throughput",
    `${report.tasks.length} tasks, ${outcomes.accepted} accepted, ${outcomes.cancelled} cancelled, ${outcomes.unfinished} unfinished`,
    `${report.observationCount} observations, ${report.duplicates} ${report.duplicates === 1 ? "duplicate" : "duplicates"}, ${report.conflictedIdentities} conflicting identities`,
    `Confidence ${confidence.exact} exact, ${confidence.derived} derived, ${confidence.estimated} estimated, ${confidence.unavailable} unavailable | evidence association ${report.association}`
  ];
  if (report.unverifiedTaskBoundaries) lines.push(report.unverifiedTaskBoundaries + " imported task boundaries lacked live receipt verification");
  if (report.unassociated.length) lines.push(report.unassociated.length + " workloads with no verified task association");
  if (report.inputDiagnostics?.length) {
    lines.push(
      "Input diagnostics",
      ...report.inputDiagnostics.slice(0, detailLimit).map((value) => "  " + value.code + " (" + value.count + ")"),
      ...beyond(report.inputDiagnostics.length, detailLimit, "input diagnostics")
    );
  }
  if (report.diagnostics.length) {
    lines.push(
      "Data quality",
      ...report.diagnostics.slice(0, detailLimit).map((row) => `  ${display(row.code)} (${row.count})${evidenceSuffix(row.evidence)}`),
      ...beyond(report.diagnostics.length, detailLimit, "diagnostic categories")
    );
  }
  const rollupDimensions = {
    repository: "Repository throughput",
    approvedStartDayUtc: "Approved-start day (UTC)",
    milestone: "Milestone throughput"
  };
  for (const [key2, title] of Object.entries(rollupDimensions)) {
    const rows = report.rollups[key2] ?? [];
    if (!rows.length) continue;
    lines.push("", title, ...rows.slice(0, rollupLimit).map(throughputRow), ...beyond(rows.length, rollupLimit, "groups"));
  }
  lines.push("", "Task timing and acceptance");
  if (!report.tasks.length) lines.push("  No task observations.");
  for (const task2 of report.tasks.slice(0, taskLimit)) lines.push(...taskLines(task2));
  lines.push(...beyond(report.tasks.length, taskLimit, "tasks"));
  lines.push("", "Ranked measured bottlenecks");
  if (!report.bottlenecks.length) lines.push("  No bottleneck observations.");
  for (const row of report.bottlenecks.slice(0, detailLimit)) {
    const share = row.cumulativeShareOfMeasuredBurden == null ? "unavailable" : formatter.format(100 * row.cumulativeShareOfMeasuredBurden) + "%";
    lines.push(
      `  ${row.activity} ${display(row.reason)} | ${row.recurrence} occurrences, ${row.retries} retries | measured process burden ${duration2(row.timing.totalMs)} (${row.timing.sampleCount}/${row.recurrence} timed) | cumulative workload share ${share} | critical-path delay ${duration2(row.criticalPathMs)}`,
      `    ${workloadLabel(row.workload)} | confidence ${row.confidence.join(", ")}${evidenceSuffix(row.evidence)}`
    );
  }
  lines.push(...beyond(report.bottlenecks.length, detailLimit, "bottleneck groups"));
  lines.push("", "Build and verification timing");
  if (!report.verification.length) lines.push("  No build or verification observations.");
  for (const row of report.verification.slice(0, detailLimit)) {
    const label3 = [row.suite, row.testCase, row.phase].filter((value) => value !== null).map(display).join(" / ");
    const { timing } = row;
    const tails = [
      timing.p95Ms === null ? "" : "p95 " + duration2(timing.p95Ms),
      timing.p99Ms === null ? "" : "p99 " + duration2(timing.p99Ms)
    ].filter(Boolean);
    const summary = Object.entries(row.outcomes).map(([outcome, count5]) => `${count5} ${outcome}`).join(", ");
    lines.push(
      `  ${row.activity} ${label3 || row.timingRole} (${row.timingRole}) | ${timing.sampleCount}/${row.population} timed | ${["total " + duration2(timing.totalMs), "median " + duration2(timing.medianMs), "max " + duration2(timing.maxMs), ...tails].join(", ")}`,
      `    ${workloadLabel(row.workload)} | ${summary}, ${row.retries} retries${evidenceSuffix(row.evidence)}`
    );
  }
  lines.push(...beyond(report.verification.length, detailLimit, "verification groups"));
  lines.push("", "Provider token usage");
  if (!report.usage.length) lines.push("  Usage unavailable.");
  for (const row of report.usage.slice(0, detailLimit)) {
    const tokens = Object.entries(row.tokens).map(([field, sample]) => {
      const count5 = sample.tokens === null ? "unavailable" : formatter.format(sample.tokens) + " tokens";
      return `${field} ${count5} (${sample.observed}/${row.observations} observed)${sample.overflow ? " [aggregate exceeds safe integer]" : ""}`;
    });
    lines.push(
      `  ${display(row.provider)} / ${display(row.model ?? "model unavailable")}${evidenceSuffix(row.evidence)}`,
      "    " + tokens.join(" | ")
    );
  }
  lines.push(...beyond(report.usage.length, detailLimit, "provider groups"));
  lines.push("  Equivalent cost unavailable. Actual expense unavailable.");
  return lines.join("\n") + "\n";
}

// src/metrics/test-adapters.ts
import { createHash as createHash11 } from "node:crypto";
var maxSourceBytes2 = 16 * 1024 * 1024;
var maxObservations2 = 2e4;
var maxDiagnostics = 100;
function empty(reason) {
  return { observations: [], diagnostics: [reason] };
}
function addDiagnostic(diagnostics, message) {
  if (diagnostics.length < maxDiagnostics) diagnostics.push(message);
  else if (diagnostics.length === maxDiagnostics) diagnostics.push("Further diagnostics omitted.");
}
function digest5(parts) {
  return createHash11("sha256").update(JSON.stringify(parts)).digest("hex");
}
function baseSpan(context, producer, seed) {
  const { repository: repository2, taskId, runId, attemptId, revision: revision2 } = context.reference;
  const scope = [producer, repository2, taskId ?? "", runId, attemptId, revision2, seed];
  return {
    schemaVersion: 1,
    kind: "span",
    reference: context.reference,
    producer: { name: producer, version: context.producerVersion },
    evidence: { id: context.evidenceId, authority: "runner" },
    activity: "verification",
    tool: producer,
    idFor: (...parts) => producer + "-" + digest5([...scope, ...parts])
  };
}
function record(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : void 0;
}
function stableId(value) {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,159}$/.test(value) ? value : void 0;
}
function label2(value) {
  return value.length > 0 && value.length <= 160 && !/[\p{Cc}\p{Cf}\\]|:\/\/|(?:^|\s)\/(?:[^/\s]+\/)|(?:password|token|secret|authorization)\s*[:=]/iu.test(value) ? value : "label-" + digest5([value]).slice(0, 16);
}
function timestamp3(value) {
  const isoWithOffset = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
  if (typeof value !== "string" || !isoWithOffset.test(value)) return void 0;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : void 0;
}
function wallTime(start, end, diagnostics, source2) {
  const startTime = timestamp3(start);
  const endTime = timestamp3(end);
  if (start != null && !startTime || end != null && !endTime) {
    addDiagnostic(diagnostics, source2 + " has an invalid wall timestamp.");
  }
  if (!startTime && endTime) addDiagnostic(diagnostics, source2 + " has an end timestamp without a known start.");
  const elapsedMs = startTime && endTime ? Date.parse(endTime) - Date.parse(startTime) : void 0;
  if (elapsedMs !== void 0 && elapsedMs < 0) {
    addDiagnostic(diagnostics, source2 + " has reversed wall timestamps.");
    return {};
  }
  return {
    ...startTime === void 0 ? {} : { timestamp: startTime },
    ...startTime === void 0 || endTime === void 0 ? {} : { end: endTime },
    ...elapsedMs === void 0 ? {} : { elapsedMs }
  };
}
function emptyCounts2() {
  return { passed: 0, failed: 0, skipped: 0, cancelled: 0 };
}
function countOutcome(counts, outcome) {
  if (outcome === "passed" || outcome === "failed" || outcome === "cancelled" || outcome === "skipped") {
    counts[outcome]++;
  }
}
function aithOutcome(source2) {
  if (source2.accepted === true && source2.state === "passed") return "passed";
  if (source2.accepted !== false) return void 0;
  switch (source2.state) {
    case "failed":
    case "skipped":
    case "cancelled":
    case "interrupted":
      return source2.state;
    default:
      return void 0;
  }
}
function projectAithGate(text2, context) {
  if (Buffer.byteLength(text2, "utf8") > maxSourceBytes2) return empty("AITH gate exceeds the source size limit.");
  let gate;
  try {
    gate = record(JSON.parse(text2));
  } catch {
    return empty("AITH gate is not valid JSON.");
  }
  const artifact = record(gate?.artifactCopy);
  const runId = stableId(artifact?.copyId);
  const suite = stableId(gate?.suiteId);
  if (!gate || gate.schemaVersion !== 1 || !suite || !Array.isArray(gate.entries)) {
    return empty("Unsupported AITH build-gate document.");
  }
  if (!runId || typeof artifact?.revision !== "string" || !/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/i.test(artifact.revision) || artifact.revision.toLowerCase() !== context.reference.revision.toLowerCase()) {
    return empty("AITH gate has no matching exact build revision and artifact-copy identity.");
  }
  const gateOutcome = aithOutcome(gate);
  if (gateOutcome !== "passed" && gateOutcome !== "failed" || gateOutcome === "passed" && gate.failureCode != null) {
    return empty("Inconsistent AITH build-gate verdict.");
  }
  if (gate.entries.length >= maxObservations2) return empty("AITH gate exceeds the observation limit.");
  const diagnostics = [];
  const observations = [];
  const counts = emptyCounts2();
  const seenEntries = /* @__PURE__ */ new Set();
  const seenRuns = /* @__PURE__ */ new Set();
  const { idFor, ...base } = baseSpan(context, "aith-runtime-smoke", runId);
  const gateId = idFor(suite);
  for (const value of gate.entries) {
    const entry2 = record(value);
    const name = stableId(entry2?.entryId);
    const outcome = entry2 && aithOutcome(entry2);
    if (!entry2 || !name || !outcome || typeof entry2.required !== "boolean" || !Array.isArray(entry2.stages) || seenEntries.has(name)) {
      return empty("Invalid or duplicate AITH workflow entry.");
    }
    if (gateOutcome === "passed" && entry2.required && outcome !== "passed") {
      return empty("AITH gate passes despite a required workflow nonpass.");
    }
    seenEntries.add(name);
    countOutcome(counts, outcome);
    const id6 = idFor(suite, name);
    const caseTiming = wallTime(entry2.startedUtc, entry2.endedUtc, diagnostics, "AITH workflow entry");
    observations.push({
      ...base,
      suite,
      id: id6,
      parentId: gateId,
      testCase: name,
      confidence: "derived",
      reason: "runtime-smoke-case",
      outcome,
      timingRole: "envelope",
      ...caseTiming
    });
    for (const stageValue of entry2.stages) {
      if (observations.length >= maxObservations2 - 1) return empty("AITH gate exceeds the observation limit.");
      const stage = record(stageValue);
      const stageRun = stableId(stage?.runId);
      const workflow = stableId(stage?.workflowId);
      const correlation2 = stableId(stage?.correlationId);
      const stageOutcome = stage && aithOutcome(stage);
      if (!stage || !stageRun || !workflow || !correlation2 || !stageOutcome || seenRuns.has(stageRun)) {
        return empty("Invalid or duplicate AITH workflow stage.");
      }
      if (outcome === "passed" && stageOutcome !== "passed") return empty("AITH case passes despite a workflow stage nonpass.");
      seenRuns.add(stageRun);
      const stageId = idFor(suite, name, stageRun);
      const sourceStageId = stableId(stage.stageId);
      const sourceIdentity = { sourceRunId: stageRun, ...sourceStageId ? { sourceStageId } : {} };
      const stageTiming = wallTime(stage.startedUtc, stage.endedUtc, diagnostics, "AITH workflow stage");
      const runtime = record(record(stage.runtimeSmokeEvidence)?.result);
      const runtimeState = runtime?.terminalState;
      const runtimeMatches = runtime && runtime.workflowId === workflow && runtime.correlationId === correlation2 && (runtimeState === "passed" || runtimeState === "failed" || runtimeState === "cancelled");
      const runtimeTiming = runtimeMatches ? wallTime(runtime.startedUtc, runtime.endedUtc, diagnostics, "AITH runtime execution") : {};
      const hasRuntimeTiming = runtimeMatches && runtimeTiming.timestamp !== void 0 && runtimeTiming.end !== void 0 && stageTiming.timestamp !== void 0 && stageTiming.end !== void 0 && runtimeTiming.timestamp >= stageTiming.timestamp && runtimeTiming.end <= stageTiming.end && (stageOutcome !== "passed" || runtimeState === "passed");
      observations.push({
        ...base,
        suite,
        id: stageId,
        parentId: id6,
        confidence: "derived",
        testCase: name,
        phase: "player-stage",
        reason: "runtime-smoke-player-stage",
        outcome: stageOutcome,
        timingRole: hasRuntimeTiming ? "envelope" : "activity",
        ...sourceIdentity,
        ...stageTiming
      });
      if (runtime && !hasRuntimeTiming) addDiagnostic(diagnostics, "AITH runtime result lacks matching stage identity, verdict, or timing.");
      if (hasRuntimeTiming) {
        if (observations.length >= maxObservations2 - 1) return empty("AITH gate exceeds the observation limit.");
        observations.push({
          ...base,
          suite,
          id: idFor(suite, name, stageRun, "execution"),
          parentId: stageId,
          confidence: "derived",
          testCase: name,
          phase: "workflow-execution",
          reason: "runtime-smoke-execution",
          outcome: runtimeState,
          ...sourceIdentity,
          ...runtimeTiming
        });
      }
    }
    if (outcome === "passed" && entry2.stages.length === 0) return empty("AITH case passes without any observed workflow stage.");
  }
  if (!gate.entries.length && gateOutcome === "passed") return empty("AITH gate passes without any observed workflow.");
  const gateTiming = wallTime(gate.startedUtc, gate.endedUtc, diagnostics, "AITH build gate");
  observations.unshift({
    ...base,
    suite,
    id: gateId,
    confidence: "derived",
    reason: "runtime-smoke-gate",
    outcome: gateOutcome,
    counts,
    timingRole: "envelope",
    ...gateTiming
  });
  return { observations, diagnostics };
}
var tapCounters = ["tests", "suites", "pass", "fail", "cancelled", "skipped", "todo"];
function parseTapDuration(value) {
  if (!/^\d+(?:\.\d+)?$/.test(value)) return void 0;
  const n = Number(value);
  return Number.isFinite(n) && n <= Number.MAX_SAFE_INTEGER ? n : void 0;
}
function tapItemOutcome(item) {
  if (item.outcome === "failed" && ["cancelledByParent", "testAborted", "testTimeoutFailure"].includes(item.failureType ?? "")) {
    return "cancelled";
  }
  return item.outcome;
}
function projectNodeTap(text2, context) {
  if (Buffer.byteLength(text2, "utf8") > maxSourceBytes2) return empty("Node TAP exceeds the source size limit.");
  const lines = text2.split(/\r?\n/);
  if (lines[0]?.replace(/^\uFEFF/, "") !== "TAP version 13") return empty("Expected a Node TAP version 13 report.");
  const diagnostics = [];
  const items = [];
  const totals = {};
  let pending;
  let diagnosticIndent;
  let plan;
  let suiteDuration;
  let invalidTotals = false;
  let bailedOut = false;
  let invalidTimingCount = 0;
  for (const line of lines.slice(1)) {
    if (diagnosticIndent !== void 0 && pending) {
      const prefix = " ".repeat(diagnosticIndent);
      if (line === prefix + "...") {
        items.push(pending);
        pending = void 0;
        diagnosticIndent = void 0;
      } else if (line.startsWith(prefix + "duration_ms: ")) {
        pending.elapsedMs = parseTapDuration(line.slice(diagnosticIndent + "duration_ms: ".length));
        if (pending.elapsedMs === void 0) invalidTimingCount++;
      } else if (line === prefix + "type: 'test'") {
        pending.type = "test";
      } else if (line === prefix + "type: 'suite'") {
        pending.type = "suite";
      } else if (/^ *failureType: '[A-Za-z]+'$/.test(line) && line.startsWith(prefix + "failureType: '")) {
        pending.failureType = line.slice(diagnosticIndent + "failureType: '".length, -1);
      }
      continue;
    }
    if (pending) {
      if (line === " ".repeat(pending.indent + 2) + "---") {
        diagnosticIndent = pending.indent + 2;
        continue;
      }
      items.push(pending);
      pending = void 0;
    }
    const result = /^( *)(ok|not ok) \d+ - ([^\r\n]+)$/.exec(line);
    if (result && result[1].length <= 256) {
      if (items.length >= maxObservations2 - 1) return empty("Node TAP exceeds the observation limit.");
      if (plan !== void 0) invalidTotals = true;
      const directive = / +# +(SKIP|TODO)(?:\s+.*)?$/i.exec(result[3]);
      const rawName = directive ? result[3].slice(0, directive.index) : result[3];
      const outcome2 = directive?.[1].toUpperCase() === "SKIP" ? "skipped" : directive ? "unknown" : result[2] === "ok" ? "passed" : "failed";
      pending = { indent: result[1].length, name: label2(rawName), outcome: outcome2 };
      continue;
    }
    if (/^ *Bail out!(?: |$)/i.test(line)) bailedOut = true;
    const planMatch = /^1\.\.(\d+)$/.exec(line);
    if (planMatch) {
      invalidTotals ||= plan !== void 0;
      plan = Number(planMatch[1]);
    }
    const counter2 = /^# (tests|suites|pass|fail|cancelled|skipped|todo) (\d+)$/.exec(line);
    if (counter2) {
      const key2 = counter2[1];
      invalidTotals ||= plan === void 0 || totals[key2] !== void 0 || !Number.isSafeInteger(Number(counter2[2]));
      totals[key2] = Number(counter2[2]);
    }
    const duration4 = /^# duration_ms (.*)$/.exec(line);
    if (duration4) {
      invalidTotals ||= plan === void 0 || suiteDuration !== void 0;
      suiteDuration = parseTapDuration(duration4[1]);
      if (suiteDuration === void 0) invalidTimingCount++;
    }
  }
  if (pending) {
    if (items.length >= maxObservations2 - 1) return empty("Node TAP exceeds the observation limit.");
    if (diagnosticIndent === void 0) items.push(pending);
  }
  if (invalidTimingCount) addDiagnostic(diagnostics, "Node TAP contains invalid duration fields.");
  const observedCounts = emptyCounts2();
  let topLevel = 0;
  let observedSuites = 0;
  let unknownTests = 0;
  const { idFor, ...base } = baseSpan(context, "node-test", context.evidenceId);
  const suite = label2(context.suite ?? "node-test");
  const suiteId = idFor(suite);
  const ancestors = [];
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index];
    item.id = idFor(suite, String(index), item.name);
    while (ancestors.length && ancestors.at(-1).indent >= item.indent) ancestors.pop();
    item.parentId = ancestors.at(-1)?.id ?? suiteId;
    if (item.indent === 0) topLevel++;
    else if (!ancestors.length || ancestors.at(-1).indent !== item.indent - 4) invalidTotals = true;
    ancestors.push(item);
    if (item.type === "suite") observedSuites++;
    else if (tapItemOutcome(item) === "unknown") unknownTests++;
    else countOutcome(observedCounts, tapItemOutcome(item));
  }
  const hasSummary = plan !== void 0 && tapCounters.every((key2) => totals[key2] !== void 0);
  const reconciled = hasSummary && !invalidTotals && plan === topLevel && totals.suites === observedSuites && totals.tests === items.length - observedSuites && totals.pass === observedCounts.passed && totals.fail === observedCounts.failed && totals.cancelled === observedCounts.cancelled && totals.skipped === observedCounts.skipped && totals.todo === unknownTests;
  const reportedFailure = observedCounts.failed + observedCounts.cancelled > 0;
  const exitMatches = context.exitCode === void 0 || context.exitCode === 0 === !reportedFailure;
  let outcome;
  if (bailedOut || !hasSummary || diagnosticIndent !== void 0) {
    outcome = "interrupted";
    addDiagnostic(diagnostics, "Node TAP ended without a complete runner summary.");
  } else if (!reconciled || !exitMatches) {
    outcome = "unknown";
    addDiagnostic(diagnostics, "Node TAP runner summary disagrees with case outcomes, plan, or command exit.");
  } else {
    outcome = reportedFailure ? "failed" : "passed";
  }
  if (totals.todo) addDiagnostic(diagnostics, "Node TAP reports TODO cases, which remain outside pass/fail/skip/cancelled counts.");
  const timing = wallTime(context.startedAt, context.endedAt, diagnostics, "Node TAP command");
  const duration3 = outcome === "failed" || outcome === "passed" ? suiteDuration : void 0;
  const observations = [{
    ...base,
    id: suiteId,
    suite,
    reason: "node-test-report",
    confidence: "exact",
    timingRole: "envelope",
    outcome,
    ...timing,
    ...duration3 === void 0 ? {} : { elapsedMs: duration3 },
    ...outcome === "failed" || outcome === "passed" ? { counts: observedCounts } : {}
  }];
  for (const item of items) {
    const isSuite = item.type === "suite";
    observations.push({
      ...base,
      id: item.id,
      parentId: item.parentId,
      suite: isSuite ? item.name : suite,
      ...isSuite ? { phase: "test-suite", timingRole: "envelope" } : { testCase: item.name },
      reason: isSuite ? "node-test-suite" : "node-test-case",
      confidence: "exact",
      outcome: tapItemOutcome(item),
      ...item.elapsedMs === void 0 ? {} : { elapsedMs: item.elapsedMs }
    });
  }
  return { observations, diagnostics };
}

// src/metrics/usage-adapters.ts
import { createHash as createHash12 } from "node:crypto";
var MAX_INPUT_BYTES = 16 * 1024 * 1024;
var MAX_OBSERVATIONS = 2e4;
var IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9._:+-]{0,159}$/;
var ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;
var CODEX = { name: "codex", version: "0.180.0" };
var PARALLEL_BURN = { name: "parallel-burn", version: "1.2.0" };
function object(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : void 0;
}
function isId(value) {
  return typeof value === "string" && IDENTIFIER.test(value);
}
function timestamp4(value) {
  if (typeof value !== "string" || value.length > 48 || !ISO_TIME.test(value)) return;
  const day = value.slice(0, 10);
  const midnight = /* @__PURE__ */ new Date(`${day}T00:00:00Z`);
  const time2 = Date.parse(value);
  if (!Number.isFinite(time2) || !Number.isFinite(midnight.valueOf()) || midnight.toISOString().slice(0, 10) !== day) return;
  return new Date(time2).toISOString();
}
function counter(record4, field) {
  const value = record4[field];
  if (value === void 0 || value === null) return;
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : Number.NaN;
}
function projectUsage(usage2, omitZero) {
  const entries2 = Object.entries(usage2).filter(([, value]) => value !== void 0);
  if (entries2.some(([, value]) => !Number.isSafeInteger(value))) return;
  const known = entries2.filter(([, value]) => !omitZero || value > 0);
  return Object.fromEntries(known);
}
function observationId(producer, sessionId, recordId) {
  const digest8 = createHash12("sha256").update(JSON.stringify([sessionId, recordId])).digest("hex");
  return `${producer}:${digest8}`;
}
function projectBounded(text2, project) {
  if (Buffer.byteLength(text2, "utf8") > MAX_INPUT_BYTES) {
    return { observations: [], diagnostics: ["Usage input exceeds 16 MiB. Select a smaller local export."] };
  }
  const observations = /* @__PURE__ */ new Map();
  let invalid = 0;
  let conflicts = 0;
  for (let offset = 0; offset < text2.length; ) {
    const newline = text2.indexOf("\n", offset);
    const end = newline === -1 ? text2.length : newline;
    const line = text2.slice(offset, end).trim();
    offset = end + 1;
    if (line === "") continue;
    let row;
    try {
      row = object(JSON.parse(line));
    } catch {
      invalid++;
      continue;
    }
    const candidate = row === void 0 ? "invalid" : project(row);
    if (candidate === void 0) continue;
    if (candidate === "invalid") {
      invalid++;
      continue;
    }
    const previous = observations.get(candidate.id);
    if (previous === void 0) {
      if (observations.size >= MAX_OBSERVATIONS) {
        return { observations: [], diagnostics: ["Usage input exceeds 20,000 observations. Select a smaller local export."] };
      }
      observations.set(candidate.id, candidate);
    } else if (previous !== null && JSON.stringify(previous) !== JSON.stringify(candidate)) {
      conflicts++;
      observations.set(candidate.id, null);
    }
  }
  const accepted = [...observations.values()].filter((observation) => observation !== null);
  const diagnostics = [];
  if (invalid > 0) diagnostics.push(`${invalid} invalid usage input records omitted.`);
  if (conflicts > 0) diagnostics.push(`${conflicts} conflicting producer observation IDs omitted.`);
  if (accepted.length === 0) diagnostics.push("No usable usage observations matched the selected scope.");
  return { observations: accepted, diagnostics };
}
function adaptCodexUsage(text2, context) {
  if (!isId(context.sessionId) || !isId(context.rootTurnId)) {
    return { observations: [], diagnostics: ["Codex usage requires a session ID and root turn ID."] };
  }
  return projectBounded(text2, (row) => {
    if (row.type !== "token_usage_record") return;
    const payload = object(row.payload);
    if (!payload) return "invalid";
    if (payload.session_id !== context.sessionId || payload.root_turn_id !== context.rootTurnId) return;
    const observedAt = timestamp4(row.timestamp);
    if (observedAt && (context.startedAt && Date.parse(observedAt) < Date.parse(context.startedAt) || context.endedAt && Date.parse(observedAt) > Date.parse(context.endedAt))) return;
    const reportedUsage = payload.usage == null ? {} : object(payload.usage);
    if (!observedAt || !reportedUsage || !isId(payload.response_id)) return "invalid";
    const usage2 = projectUsage({
      input: counter(reportedUsage, "input_tokens"),
      cachedInput: counter(reportedUsage, "cached_input_tokens"),
      cacheWrite: counter(reportedUsage, "cache_write_input_tokens"),
      output: counter(reportedUsage, "output_tokens"),
      reasoningOutput: counter(reportedUsage, "reasoning_output_tokens")
    }, false);
    if (!usage2) return "invalid";
    return {
      schemaVersion: 1,
      kind: "usage",
      id: observationId(CODEX.name, context.sessionId, payload.response_id),
      reference: context.reference,
      producer: CODEX,
      evidence: { id: context.evidenceId, authority: "provider" },
      timestamp: observedAt,
      confidence: Object.keys(usage2).length ? "exact" : "unavailable",
      provider: "codex",
      model: isId(payload.model) ? payload.model : void 0,
      usage: usage2
    };
  });
}
function adaptParallelBurnUsage(text2, context) {
  if (!isId(context.sessionId)) {
    return { observations: [], diagnostics: ["Parallel Burn usage requires a session ID."] };
  }
  return projectBounded(text2, (row) => {
    if (row.session_id !== context.sessionId) return;
    const observedAt = timestamp4(row.timestamp);
    if (observedAt && (context.startedAt && Date.parse(observedAt) < Date.parse(context.startedAt) || context.endedAt && Date.parse(observedAt) > Date.parse(context.endedAt))) return;
    const reportedUsage = object(row.usage);
    if (row.schema_version !== "1.0" || !observedAt || !reportedUsage || !isId(row.message_id) || !isId(row.model)) return "invalid";
    const granular = object(reportedUsage.cache_creation) ?? {};
    const shortCache = counter(granular, "ephemeral_5m_input_tokens");
    const longCache = counter(granular, "ephemeral_1h_input_tokens");
    const totalCache = counter(reportedUsage, "cache_creation_input_tokens");
    const usage2 = projectUsage({
      input: counter(reportedUsage, "input_tokens"),
      output: counter(reportedUsage, "output_tokens"),
      cachedInput: counter(reportedUsage, "cache_read_input_tokens"),
      cacheWrite: Math.max(totalCache ?? 0, (shortCache ?? 0) + (longCache ?? 0))
    }, true);
    if (!usage2) return "invalid";
    return {
      schemaVersion: 1,
      kind: "usage",
      id: observationId(PARALLEL_BURN.name, context.sessionId, row.message_id),
      reference: context.reference,
      producer: PARALLEL_BURN,
      evidence: { id: context.evidenceId, authority: "provider" },
      timestamp: observedAt,
      confidence: Object.keys(usage2).length ? "derived" : "unavailable",
      provider: "anthropic",
      model: row.model,
      usage: usage2
    };
  });
}

// src/metrics/cli.ts
var help = [
  "Captain engineering metrics",
  "  import --format tap|aith|unity|codex|parallel-burn --context FILE INPUT",
  "  captain --authority-root DIRECTORY --intent ID --repository OWNER/REPOSITORY",
  "  capture --context FILE --output DIRECTORY -- EXECUTABLE [ARGUMENTS...]",
  "  history --directory STORE [--authority-root DIRECTORY] [--custody-context FILE] [--text]",
  "  history-add --directory STORE --context FILE INPUT",
  "  portable-export --directory DIRECTORY [--captain-context FILE] [--bindings FILE] [INPUT...]",
  "  portable-replay --manifest FILE --bundle FILE [--trust FILE --attestation FILE]",
  "  merge FILE [FILE...]",
  "  report [--text] [--captain-context FILE] FILE [FILE...]",
  "  hosted-discover --github-query FILE [--previous SNAPSHOT] [--snapshot-only]",
  "  hosted-discover --replay SNAPSHOT [--context FILE]",
  "  hosted-propose --replay SNAPSHOT --request FILE [--context FILE] [--previous PROPOSAL]",
  "  Hosted Actions guidance in docs/quota-aware-verification.md and docs/hosted-actions-discovery.md"
].join("\n");
var importContext = external_exports.object({
  reference: metricsReference,
  evidenceId: external_exports.string().min(1).max(180),
  producerVersion: external_exports.string().max(40).optional(),
  suite: external_exports.string().max(180).optional(),
  exitCode: external_exports.number().int().optional(),
  startedAt: external_exports.string().datetime({ offset: true }).optional(),
  endedAt: external_exports.string().datetime({ offset: true }).optional(),
  sessionId: external_exports.string().min(1).max(180).optional(),
  rootTurnId: external_exports.string().min(1).max(180).optional()
}).strict();
function required(value, option) {
  if (!value) throw new Error("required option: " + option);
  return value;
}
function one(values) {
  if (values.length !== 1) throw new Error("select exactly one input file");
  return values[0];
}
function writeJSON(value, limit = maxSourceBytes) {
  const text2 = JSON.stringify(value) + "\n";
  if (Buffer.byteLength(text2) > limit) throw new Error("metrics export exceeds the output bound");
  process.stdout.write(text2);
}
function writeBundle(input, notes) {
  const diagnostics = [...notes];
  const normalized = normalizeObservations(input, (code) => {
    if (code === "invalid-observation" || code === "producer-identity-conflict") diagnostics.push({ code, count: 1 });
  });
  writeJSON({ schemaVersion: 1, observations: normalized.observations, diagnostics: combineInputDiagnostics(diagnostics) });
}
async function importObservations(format2, pathname, contextPath) {
  const source2 = await readMetricsInput(pathname, maxSourceBytes, true);
  const text2 = source2.replace(/^\uFEFF/, "");
  const ctx = importContext.parse(JSON.parse(await readMetricsInput(contextPath, 8192)));
  const version = () => required(ctx.producerVersion, "context.producerVersion");
  const sessionId = () => required(ctx.sessionId, "context.sessionId");
  let projected;
  switch (format2) {
    case "tap":
      projected = projectNodeTap(text2, { ...ctx, producerVersion: version() });
      break;
    case "aith":
      projected = projectAithGate(text2, { ...ctx, producerVersion: version() });
      break;
    case "unity":
      projected = projectUnityBuild(text2, ctx);
      break;
    case "codex":
      if (version() !== "0.180.0") throw new Error("Codex usage supports exporter version 0.180.0");
      projected = adaptCodexUsage(text2, { ...ctx, sessionId: sessionId(), rootTurnId: required(ctx.rootTurnId, "context.rootTurnId") });
      break;
    case "parallel-burn":
      if (version() !== "1.2.0") throw new Error("Parallel Burn usage supports producer version 1.2.0");
      projected = adaptParallelBurnUsage(text2, { ...ctx, sessionId: sessionId() });
      break;
    default:
      throw new Error("unknown metrics import format");
  }
  const sha2565 = createHash15("sha256").update(source2).digest("hex");
  for (const message of projected.diagnostics.slice(0, 100)) process.stderr.write("Metrics: " + message + "\n");
  const notes = projected.diagnostics.length ? [{ code: "producer-diagnostic", count: projected.diagnostics.length }] : [];
  writeBundle(projected.observations.map((value) => ({ ...value, evidence: { ...value.evidence, sha256: sha2565 } })), notes);
}
var captainContext = external_exports.object({
  authorityRoot: external_exports.string().min(1).max(2048),
  intentId: external_exports.string().min(1).max(120),
  repository: external_exports.string().min(1).max(180)
}).strict();
async function authenticatedRuns(paths) {
  if (paths.length > 16) throw new Error("select at most sixteen Captain authority contexts");
  const observations = [];
  for (const path9 of paths) {
    const context = captainContext.parse(JSON.parse(await readMetricsInput(path9, 8192)));
    observations.push(...await readCaptainObservations(context));
  }
  return observations;
}
var custodyReference2 = external_exports.object({
  manifest: portableEvidenceRefSchema,
  attestation: portableEvidenceRefSchema.optional()
}).strict();
var custodyContext = external_exports.object({
  manifestPath: external_exports.string().min(1).max(2048),
  bundlePath: external_exports.string().min(1).max(2048),
  attestationPath: external_exports.string().min(1).max(2048).optional(),
  trust: custodyReference2.optional()
}).strict();
async function replayFiles(context) {
  const bytes = async (file, limit = maxSourceBytes) => Buffer.from(await readMetricsInput(file, limit, true), "utf8");
  return replayPortableMetrics({
    manifest: await bytes(context.manifestPath),
    bundle: await bytes(context.bundlePath),
    attestation: context.attestationPath ? await bytes(context.attestationPath, 8192) : void 0,
    trust: context.trust
  });
}
async function* custodyBundles(contexts) {
  for (const pathname of contexts) {
    const context = custodyContext.parse(JSON.parse(await readMetricsInput(pathname, 8192)));
    const replay = await replayFiles(context);
    if (replay.integrity !== "custody-pinned") throw new Error("history custody inputs require a pinned manifest");
    yield { observations: replay.observations, authenticatedCaptain: replay.authenticatedCaptain };
  }
}
function formatHistory(report) {
  const { population, rollups: rollups2, coverage } = report;
  const lines = [
    "Engineering throughput history",
    population.population + " tasks, " + population.accepted + " accepted, " + population.cancelled + " cancelled, " + population.unfinished + " unfinished, " + population.unverified + " unverified",
    coverage.observations + " observations in " + coverage.latestSourceSnapshots + " current source snapshots"
  ];
  const formatProcess = (value) => value === null ? "unavailable" : value.toFixed(2) + " ms";
  lines.push("Measured process time across source scopes " + formatProcess(report.measurements.processMs.total));
  for (const [dimension, rows] of Object.entries(rollups2)) {
    lines.push("", dimension);
    for (const row of rows.slice(-32)) {
      lines.push("  " + row.key + " | " + row.population + " tasks, " + row.accepted + " accepted, " + row.unfinished + " unfinished, " + row.cancelled + " cancelled, " + row.unverified + " unverified | process " + formatProcess(row.measurements.processMs.total));
    }
    if (rows.length > 32) lines.push("  " + (rows.length - 32) + " additional cohorts in the machine-readable report");
  }
  for (const issue of report.diagnostics) lines.push("  " + issue.code + " (" + issue.count + ")");
  return lines.join("\n") + "\n";
}
async function readJSON(path9, limit = maxSourceBytes) {
  return JSON.parse(await readMetricsInput(path9, limit));
}
async function readHostedReplay(path9, contextPath) {
  const { analyzeHostedActions: analyzeHostedActions2, hostedActionsAnalysisContext: hostedActionsAnalysisContext2 } = await Promise.resolve().then(() => (init_hosted_actions(), hosted_actions_exports));
  const { hostedActionsSnapshotSchema: hostedActionsSnapshotSchema2 } = await Promise.resolve().then(() => (init_hosted_actions_collector(), hosted_actions_collector_exports));
  const snapshot = hostedActionsSnapshotSchema2.parse(await readJSON(path9));
  const context = contextPath ? hostedActionsAnalysisContext2.parse(await readJSON(contextPath, 512 * 1024)) : void 0;
  return analyzeHostedActions2({ ...snapshot, source: snapshot.source === "fixture" ? "fixture" : "operator" }, context);
}
async function main([command, ...args]) {
  switch (command) {
    case void 0:
    case "--help":
      process.stdout.write(help + "\n");
      return;
    case "import": {
      const { values, positionals } = parseArgs({
        args,
        options: { format: { type: "string" }, context: { type: "string" } },
        allowPositionals: true
      });
      await importObservations(required(values.format, "--format"), one(positionals), required(values.context, "--context"));
      return;
    }
    case "captain": {
      const { values } = parseArgs({
        args,
        options: { "authority-root": { type: "string" }, intent: { type: "string" }, repository: { type: "string" } }
      });
      const observations = await readCaptainObservations({
        authorityRoot: required(values["authority-root"], "--authority-root"),
        intentId: required(values.intent, "--intent"),
        repository: required(values.repository, "--repository")
      });
      writeBundle(observations, []);
      return;
    }
    case "history": {
      const { values } = parseArgs({
        args,
        options: {
          directory: { type: "string" },
          "authority-root": { type: "string" },
          "custody-context": { type: "string", multiple: true },
          text: { type: "boolean" }
        }
      });
      const custody = values["custody-context"];
      const report = await readHistoryReport(required(values.directory, "--directory"), {
        authorityRoot: values["authority-root"],
        portable: custody?.length ? custodyBundles(custody) : void 0
      });
      if (values.text) process.stdout.write(formatHistory(report));
      else writeJSON(report, maxSourceBytes * 2);
      return;
    }
    case "history-add": {
      const { values, positionals } = parseArgs({
        args,
        options: { directory: { type: "string" }, context: { type: "string" } },
        allowPositionals: true
      });
      const metadata2 = JSON.parse(await readMetricsInput(required(values.context, "--context"), 8192));
      const { observations } = await readBundles([one(positionals)]);
      const checkpoint = buildHistoryCheckpoint(observations, metadata2);
      const written = await writeHistoryCheckpoint(required(values.directory, "--directory"), checkpoint);
      writeJSON({ schemaVersion: 1, status: written.status, coverage: checkpoint.coverage });
      return;
    }
    case "portable-export": {
      const { values, positionals } = parseArgs({
        args,
        options: {
          directory: { type: "string" },
          "captain-context": { type: "string", multiple: true },
          bindings: { type: "string" }
        },
        allowPositionals: true
      });
      const contexts = values["captain-context"] ?? [];
      if (!contexts.length && !positionals.length) throw new Error("portable export needs observations or a Captain context");
      const sources = positionals.length ? await readBundles(positionals) : { observations: [] };
      const bindings = values.bindings ? new Map(external_exports.array(external_exports.tuple([external_exports.string().max(2048), portableMetricsBindingSchema])).max(2e4).parse(JSON.parse(await readMetricsInput(values.bindings)))) : void 0;
      const observations = sources.observations.map((value) => observationSchema.parse(value));
      const authenticatedCaptain = await authenticatedRuns(contexts);
      const result = await writePortableMetrics(required(values.directory, "--directory"), {
        observations,
        authenticatedCaptain,
        bindings
      });
      writeJSON({ schemaVersion: 1, ...result });
      return;
    }
    case "portable-replay": {
      const { values } = parseArgs({
        args,
        options: {
          manifest: { type: "string" },
          bundle: { type: "string" },
          attestation: { type: "string" },
          trust: { type: "string" }
        }
      });
      const context = {
        manifestPath: required(values.manifest, "--manifest"),
        bundlePath: required(values.bundle, "--bundle"),
        attestationPath: values.attestation,
        trust: values.trust ? custodyReference2.parse(JSON.parse(await readMetricsInput(values.trust, 8192))) : void 0
      };
      const replay = await replayFiles(context);
      writeJSON({
        schemaVersion: 1,
        integrity: replay.integrity,
        origin: replay.origin,
        manifest: replay.manifestDigest,
        report: replay.report
      }, maxSourceBytes * 2);
      return;
    }
    case "capture": {
      const divider = args.indexOf("--");
      if (divider < 0 || !args[divider + 1]) throw new Error("capture needs an executable after --");
      const { values } = parseArgs({
        args: args.slice(0, divider),
        options: { context: { type: "string" }, output: { type: "string" } }
      });
      const context = external_exports.object({
        reference: metricsReference,
        id: external_exports.string(),
        evidenceId: external_exports.string(),
        activity: external_exports.enum(activities),
        reason: external_exports.string(),
        tool: external_exports.string().optional(),
        retry: external_exports.boolean().optional(),
        timingRole: external_exports.enum(["activity", "envelope"]).optional(),
        dependsOn: external_exports.array(external_exports.string()).optional()
      }).strict().parse(JSON.parse(await readMetricsInput(required(values.context, "--context"), 8192)));
      process.exitCode = await captureMetrics({
        ...context,
        cwd: process.cwd(),
        executable: args[divider + 1],
        args: args.slice(divider + 2),
        outputDirectory: required(values.output, "--output")
      });
      return;
    }
    case "hosted-discover": {
      const { values } = parseArgs({ args, options: {
        "github-query": { type: "string" },
        replay: { type: "string" },
        context: { type: "string" },
        previous: { type: "string" },
        "snapshot-only": { type: "boolean" }
      } });
      if (values.replay) {
        if (values["github-query"] || values.previous || values["snapshot-only"]) {
          throw new Error("Replay and live collection options are mutually exclusive");
        }
        writeJSON(await readHostedReplay(values.replay, values.context));
        return;
      }
      if (values.context) throw new Error("Apply evidence context to a replay of the captured snapshot");
      const { collectHostedActions: collectHostedActions2, hostedActionsQuerySchema: hostedActionsQuerySchema2, hostedActionsSnapshotSchema: hostedActionsSnapshotSchema2 } = await Promise.resolve().then(() => (init_hosted_actions_collector(), hosted_actions_collector_exports));
      const query = hostedActionsQuerySchema2.parse(await readJSON(required(values["github-query"], "--github-query"), 32 * 1024));
      const previous = values.previous ? hostedActionsSnapshotSchema2.parse(await readJSON(values.previous)) : void 0;
      const snapshot = await collectHostedActions2({ ...query, previous });
      if (values["snapshot-only"]) writeJSON(snapshot);
      else {
        const { analyzeHostedActions: analyzeHostedActions2 } = await Promise.resolve().then(() => (init_hosted_actions(), hosted_actions_exports));
        writeJSON(analyzeHostedActions2(snapshot));
      }
      return;
    }
    case "hosted-propose": {
      const { values } = parseArgs({ args, options: {
        replay: { type: "string" },
        request: { type: "string" },
        context: { type: "string" },
        previous: { type: "string" }
      } });
      const { createHostedProposal: createHostedProposal2 } = await Promise.resolve().then(() => (init_hosted_actions_proposal(), hosted_actions_proposal_exports));
      const request = await readJSON(required(values.request, "--request"), 128 * 1024);
      const report = await readHostedReplay(required(values.replay, "--replay"), values.context);
      const previous = values.previous ? await readJSON(values.previous) : void 0;
      writeJSON(createHostedProposal2(report, request, previous));
      return;
    }
    case "merge":
    case "report": {
      const { values, positionals } = parseArgs({
        args,
        options: { text: { type: "boolean" }, "captain-context": { type: "string", multiple: true } },
        allowPositionals: true
      });
      const contexts = values["captain-context"] ?? [];
      const { observations, diagnostics } = positionals.length || !contexts.length ? await readBundles(positionals) : { observations: [], diagnostics: [] };
      if (command === "merge") {
        if (values.text || contexts.length) throw new Error("report options are unavailable for merge");
        writeBundle(observations, diagnostics);
      } else {
        const report = { ...aggregateMetrics(observations, await authenticatedRuns(contexts)), inputDiagnostics: diagnostics };
        if (values.text) process.stdout.write(formatMetricsReport(report));
        else writeJSON(report, maxSourceBytes * 2);
      }
      return;
    }
    default:
      throw new Error("unknown metrics command");
  }
}
main(process.argv.slice(2)).catch((error) => {
  const message = error instanceof Error && !(error instanceof SyntaxError) && !(error instanceof external_exports.ZodError) && !("code" in error) ? error.message : "invalid or inaccessible metrics input";
  process.stderr.write("Metrics: " + message + "\n");
  process.exitCode = 1;
});
