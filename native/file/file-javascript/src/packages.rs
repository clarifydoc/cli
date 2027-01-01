//! The names that packages have.

/// Whether a package is one that keeps data: a database, or what maps classes to its tables.
///
// port: src/extractors/plugins/javascript/packages.ts#npmPackages@e1d9af13f7de
// port: src/extractors/plugins/javascript/data-sources.ts#ORM_PACKAGES@cfe1b57fe372
#[rustfmt::skip]
pub fn npm_packages(name: &str) -> bool {
    matches!(
        name,
        "prisma" | "@prisma/client" | "typeorm" | "sequelize" | "sequelize-typescript" | "drizzle-orm" | "@mikro-orm/core" | "mongoose" | "objection" | "bookshelf"
            | "knex" | "kysely" | "dynamoose" | "@nestjs/typeorm" | "@nestjs/mongoose" | "@nestjs/sequelize"
            | "pg" | "postgres" | "mysql" | "mysql2" | "mssql" | "oracledb" | "sqlite3" | "better-sqlite3" | "redis" | "ioredis" | "mongodb" | "@elastic/elasticsearch" | "cassandra-driver"
            | "@supabase/supabase-js" | "firebase-admin" | "@google-cloud/firestore" | "@aws-sdk/lib-dynamodb" | "@vercel/postgres" | "@neondatabase/serverless" | "@planetscale/database" | "@libsql/client"
    )
}

#[cfg(test)]
mod tests {
    use super::npm_packages;

    #[test]
    fn a_package_that_keeps_data_is_known() {
        assert_eq!(["typeorm", "pg", "@libsql/client", "express", "typeorm/browser", ""].map(npm_packages), [true, true, true, false, false, false]);
    }
}
